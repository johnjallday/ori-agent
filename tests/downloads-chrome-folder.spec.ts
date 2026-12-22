import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pair } from './helpers/downloads-chrome';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

// Getting Downloads for Ori from Ori itself, on a fresh isolated demo:
//   ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX tests/downloads-chrome-folder.spec.ts
// Loading the folder in real Chrome is the manual check in
// extensions/downloads/README.md.
requireMailroomDemo();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });

const evidence = 'tasks/evidence-downloads-chrome-folder';
const NAME = 'downloads-for-ori-chrome-extension';
const SHIPPED = ['bridge.js', 'manifest.json', 'options.html', 'options.js', 'worker.js'];

test('the press puts the extension in one folder, and the steps say how to load it', async ({
  page,
  baseURL,
  context
}) => {
  page.setDefaultTimeout(20000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  // The demo's home is its data directory too.
  const made = () => readdirSync(home).filter(name => name.includes('for-ori'));
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const { folder } = await json(
    await page.request.post('/api/workspaces', {
      data: { name: 'Downloads desk', blank: true, anchor_path: src }
    })
  );
  const browser = async () => json(await page.request.get('/api/downloads/browser'));
  await expect.poll(async () => (await browser()).available, { timeout: 15000 }).toBe(true);

  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const section = room.locator('.dm-chrome');
  const button = (name: string) => section.getByRole('button', { name, exact: true });
  const path = section.locator('.dm-chrome-path');
  const whenToHelp = async () => {
    await page.goto('/?view=map');
    await page.locator(`.ws-map-tile[data-ws-id="${folder.id}"] [data-mailroom]`).click();
    await room.getByRole('button', { name: 'When to help' }).first().click();
    await expect(section).toContainText('Chrome isn’t connected.');
  };
  const shot = async (name: string) => {
    await section.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await section.screenshot({ path: join(evidence, `${name}.png`) });
  };
  const whole = () => {
    expect(made()).toEqual([NAME]);
    expect(readdirSync(join(home, NAME)).sort()).toEqual(SHIPPED);
    for (const file of SHIPPED)
      expect(readFileSync(join(home, NAME, file))).toEqual(
        readFileSync(join('extensions/downloads', file))
      );
  };

  await test.step('opening the section and reading the status make nothing', async () => {
    await whenToHelp();
    await expect(path).toBeHidden();
    await expect(section.locator('ol')).toContainText('chrome://extensions');
    await expect(section.getByRole('link')).toHaveCount(0);
    const refused = await page.request.post('/api/downloads/browser/folder', {
      data: {},
      headers: { Origin: 'http://example.com' }
    });
    expect(refused.status()).toBe(403);
    expect((await page.request.get('/api/downloads/browser/folder')).ok()).toBe(false);
    expect(made()).toEqual([]);
    await shot('1-before');
  });

  await test.step('something else at the path is refused and left as it is', async () => {
    writeFileSync(join(home, NAME), 'mine');
    await button('Get Downloads for Ori').click();
    await expect(section).toContainText('Move it away, then try again.');
    await expect(path).toBeHidden();
    expect(readFileSync(join(home, NAME), 'utf8')).toBe('mine');
    await shot('2-refused');
    rmSync(join(home, NAME));
  });

  await test.step('the press shows the folder’s path, by keyboard, and claims no Finder', async () => {
    await button('Get Downloads for Ori').focus();
    await page.keyboard.press('Enter');
    await expect(path).toBeVisible();
    const shown = (await path.textContent())!;
    expect(shown.endsWith(`/${NAME}`)).toBe(true);
    expect(existsSync(join(shown, 'manifest.json'))).toBe(true);
    whole();
    await expect(section).toContainText('Finder didn’t show it');
    await expect(section).not.toContainText('Finder shows');
    await expect(button('Show the folder in Finder')).toBeFocused();
    await button('Copy the folder’s path').click();
    await expect(section).toContainText('Copied the folder’s path.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shown);
    await button('Show the folder in Finder').click();
    await expect(section).toContainText('Finder didn’t show it');
    await expect(path).toHaveText(shown);
    whole();
  });

  await test.step('a later visit still shows it, also while a code waits', async () => {
    await whenToHelp();
    await expect(path).toBeVisible();
    await expect(button('Show the folder in Finder')).toBeVisible();
    for (const [size, width, height] of [
      ['wide', 1440, 900],
      ['narrow', 390, 844]
    ] as const)
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const box = (await section.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(await room.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
        await shot(`3-folder-${size}-${theme}`);
      }
    await button('Get pairing code').click();
    const field = section.getByRole('textbox', { name: 'One-time pairing code' });
    await expect(field).toHaveValue(/^\d+\.[a-f0-9]{64}$/);
    await expect(section).toContainText('If Downloads for Ori isn’t in Chrome yet:');
    await expect(path).toBeVisible();
    await shot('4-code-waiting');
    // Connected, there is nothing left to load.
    expect(await pair(baseURL!, (await field.inputValue()).split('.')[1])).toBeTruthy();
    await expect(section).toContainText('Chrome is connected.');
    await expect(path).toHaveCount(0);
    await expect(section.locator('ol')).toHaveCount(0);
    await shot('5-connected');
  });
});
