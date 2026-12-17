import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_AWAY_DEMO;
const evidence = 'tasks/evidence-away-file-review';
const step = process.env.ORI_AWAY_STEP || 'activate';
const managers = ['Robin', 'Arthur', 'Drew'];
const originals = {
  'Documents/Contract.txt': 'Contract expires on 2031-03-12.',
  'Downloads/Handbook.pdf': 'synthetic download',
  'Downloads/Handbook (1).pdf': 'synthetic download',
  'Desktop/Poster draft.psd': 'synthetic design',
  'Desktop/Poster export.png': 'synthetic export'
};

test.skip(!sandbox, 'requires a fresh split-profile wt demo');
test('Heading out asks once for exact scope; no weather or review on cancel', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(await realpath(sandbox!)).toBe(sandbox);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(sandbox!, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const headers = { Origin: baseURL! };
  const endpoint = '/api/heading-out/review';
  const view = async () =>
    (await request.post(endpoint, { headers, data: { action: 'view' } })).json();
  await installLocalCdn(page);
  await page.addInitScript(() => {
    localStorage.setItem('ori.heading-out', JSON.stringify({ mode: 'device' }));
    navigator.geolocation.getCurrentPosition = () => {
      throw new Error('unexpected location request');
    };
  });
  const weather: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/heading-out')) weather.push(req.url());
  });
  const panel = page.locator('#homeHeadingOut');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const shot = async (state: string) => page.screenshot({ path: `${evidence}/${state}.png` });
  if (step === 'report') {
    await expect
      .poll(async () => (await view()).state, { timeout: 65000, intervals: [3000] })
      .toBe('complete');
    for (const phone of [false, true]) {
      await page.setViewportSize(
        phone ? { width: 390, height: 844 } : { width: 1440, height: 960 }
      );
      await page.goto(phone ? '/?view=tree' : '/?view=map');
      if (phone) {
        await page.locator('#personalAssistantLauncher').click();
        const today = page.locator('#todayAwayReview');
        await expect(today).toBeVisible();
        await shot('phone-today');
        await today.click();
      } else await button('Heading out').click();
      await expect(panel).toContainText('Review complete');
      for (const [key, text] of Object.entries({
        documents: 'expires on 2031-03-12',
        downloads: 'Possible copy or version',
        desktop: 'Working group or export'
      })) {
        const result = panel.getByText(text, { exact: false }).first();
        await expect(result).toBeVisible();
        await result.evaluate(el => el.scrollIntoView({ block: 'center' }));
        await shot(`${phone ? 'phone' : 'desktop'}-${key}`);
      }
      const box = panel.locator('[data-panel]');
      expect(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    for (const [key, room] of Object.entries({
      documents: 'Library',
      downloads: 'Mailroom',
      desktop: 'Workbench'
    })) {
      const path = await panel
        .getByRole('link', { name: `Investigate in ${room} →` })
        .getAttribute('href');
      const tab = await page.context().newPage();
      await installLocalCdn(tab);
      await tab.goto(path!);
      await expect(tab.locator(`[data-interior="${key}"]`)).toBeVisible({ timeout: 10000 });
      await tab.close();
    }
    expect(weather).toEqual([]);
    for (const [path, bytes] of Object.entries(originals))
      expect(await readFile(join(home, path), 'utf8')).toBe(bytes);
    return;
  }
  if (!(await (await request.get('/api/personal-hq/status')).json()).status.valid) {
    await freshGuidedHQ(request);
    for (const name of ['Documents', 'Downloads', 'Desktop']) await mkdir(join(home, name));
    for (const [path, bytes] of Object.entries(originals))
      await writeFile(join(home, path), bytes, { flag: 'wx' });
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
    const quick = async (action: string, fields = {}) => {
      const res = await request.post('/api/personal-assistant/everyday-folders', {
        headers,
        data: { hq, action, ...fields }
      });
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()).folders;
    };
    const rows = await quick('review');
    const setup = await quick('setup', {
      selected: Object.fromEntries(rows.map(f => [f.key, f.review]))
    });
    const hired = await quick('hire', {
      hires: Object.fromEntries(
        setup.map((f, i) => [
          f.key,
          {
            name: managers[i],
            character: f.character,
            workspace_id: f.workspace_id,
            review: f.hire_review
          }
        ])
      )
    });
    expect(hired.map(f => f.manager)).toEqual(managers);
  }
  const initial = await view();
  expect(
    initial.folders.map(f => f.manager),
    JSON.stringify(initial)
  ).toEqual(managers);
  for (const mobile of [false, true]) {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 960 });
    await page.goto(mobile ? '/?view=tree' : '/?view=map');
    await expect(page.locator('#cockpitCaptureBtn + #homeHeadingOut')).toBeVisible();
    await button('Heading out').click();
    await expect(button('Activate Away Mode')).toBeDisabled();
    for (const name of managers)
      await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
    await panel.getByLabel('Read contents locally for Documents').check();
    await shot(mobile ? 'phone-scope' : 'desktop-scope');
    await button('Activate Away Mode').click();
    await expect(panel).toContainText('Documents · Robin · Local text + metadata');
    await expect(panel).toContainText('Downloads · Arthur · Metadata only');
    await expect(panel).toContainText('Desktop · Drew · Metadata only');
    await shot(mobile ? 'phone-confirm' : 'desktop-confirm');
    if (!mobile) {
      await button('Cancel').click();
      await button('Close departure check').click();
      expect((await view()).state).toBeUndefined();
    }
  }
  await button('Confirm this review').click();
  await expect(panel).toContainText('While you were away');
  await shot('phone-waiting');
  expect(weather).toEqual([]);
  expect((await view()).folders.map(f => f.contents)).toEqual([true, false, false]);
  for (const [path, bytes] of Object.entries(originals))
    expect(await readFile(join(home, path), 'utf8')).toBe(bytes);
});
