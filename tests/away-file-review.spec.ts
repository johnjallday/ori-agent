import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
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
test(`Heading out · ${step}`, async ({ page, request, baseURL }) => {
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
  const toggle = panel.getByRole('switch', { name: 'Away Mode' });
  const keepRunning = panel.getByLabel('Keep running while I use this Mac');
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const shot = async (state: string) => page.screenshot({ path: `${evidence}/${state}.png` });
  // Optional continuation phases use the dev scripted ticket runner, a
  // controlled Mac input fixture and the same preserved demo across restart.
  if (step === 'interrupt' || step === 'resume') {
    test.setTimeout(240000);
    await page.goto('/?view=map');
    await button('Heading out').click();
    const marker = join(home, 'simulate-return');
    const changed = 'Contract expires on 2033-10-04.';
    const contract = join(home, 'Documents', 'Contract.txt');
    const desktop = join(home, 'Desktop');
    const wait = async (state: string) =>
      expect
        .poll(async () => (await view()).state, { timeout: 180000, intervals: [2000] })
        .toBe(state);
    if (step === 'resume') {
      await expect(panel).toContainText('Ori restarted');
      const first = (await view()).folders[0];
      const before = first.progress;
      const checked = first.findings.find(
        (f: { path: string }) => f.path === 'Contract.txt'
      ).checked;
      expect(checked).toBeTruthy();
      expect(before.remaining).toBeGreaterThan(0);
      expect(before.remaining).toBeLessThan(before.total);
      // Keep the HID fixture reporting continuous input through completion.
      // Ordinary Resume should pause; switching on explicitly should not.
      await expect(toggle).toHaveText(/Paused/);
      await expect(keepRunning).not.toBeChecked();
      await button('Resume').click();
      await expect(panel).toContainText('Welcome back', { timeout: 10000 });
      const pressure = join(home, 'simulate-pressure');
      await writeFile(pressure, 'high', { flag: 'wx' });
      await toggle.click();
      await expect(toggle).toBeChecked();
      await expect(panel).toContainText('Runs at low priority while you use this Mac');
      await button('Close departure check').click();
      await expect(toggle).toContainText('Mac memory pressure is high.');
      await expect(toggle).toHaveAccessibleDescription(/Waiting.*memory pressure/);
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      await expect(panel).toContainText('Your progress is saved');
      expect((await view()).folders[0].progress).toEqual(before);
      await expect(keepRunning).toBeChecked();
      await shot('switch-paused');
      await toggle.click();
      await expect(toggle).toHaveText(/Waiting/);
      await page.reload();
      await expect(toggle).toBeChecked();
      await expect(toggle).toContainText('Mac memory pressure is high.');
      await expect(button('Check the forecast')).not.toBeVisible();
      await shot('switch-waiting');
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(toggle.locator('[data-switch-reason]')).toBeInViewport();
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
      await shot('switch-phone');
      await page.setViewportSize({ width: 1280, height: 720 });
      await unlink(pressure);
      // No two-minute quiet window after actual pressure clears.
      await expect(toggle).toHaveText(/Done/, { timeout: 45000 });
      await expect(toggle.locator('[data-switch-reason]')).toBeHidden();
      await expect(toggle).not.toContainText('memory pressure');
      await expect(toggle).not.toBeChecked();
      await unlink(marker);
      await button('Heading out').click();
      await expect(panel).toContainText('Skipped · folder or manager access changed');
      await expect(panel).not.toContainText('Poster');
      const result = await view();
      expect(result.folders[0].progress).toMatchObject({ total: 301, remaining: 0, reused: 0 });
      const completed = result.folders[0].findings.find(
        (f: { path: string }) => f.path === 'Contract.txt'
      );
      expect(completed.checked).toBe(checked);
      expect(result.folders[0].progress.incomplete).toBe(0);
      expect(result.folders[1].progress).toMatchObject({ total: 2, remaining: 0, reused: 2 });
      expect(result.folders[2].findings).toBeUndefined();
      await panel.getByText(/Skipped · folder/).scrollIntoViewIfNeeded();
      await shot('revoked');
      await rename(desktop + '-revoked', desktop);
      for (const [path, bytes] of Object.entries(originals))
        expect(await readFile(join(home, path), 'utf8')).toBe(
          path.startsWith('Documents/') ? changed : bytes
        );
      await button('End review').click();
      await button('Inspect saved records').click();
      await expect(panel).toContainText('Saved Away records');
      await button('Forget Away records').click();
      await button('Forget all records').click();
      await expect(button('Activate Away Mode')).toBeVisible();
      expect((await view()).saved).toBeUndefined();
      return;
    }
    expect((await view()).state).toBe('complete');
    await button('End review').click();
    expect(await readFile(contract, 'utf8')).toBe(originals['Documents/Contract.txt']);
    await rename(contract, join(home, 'original-contract.txt'));
    for (let i = 0; i < 300; i++)
      await writeFile(
        join(home, 'Documents', `sample-${i}.md`),
        'Synthetic sample. '.repeat(1000),
        { flag: 'wx' }
      );
    await writeFile(contract, changed, { flag: 'wx' });
    for (const name of managers)
      await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
    await panel.getByLabel('Read contents locally for Documents').check();
    await button('Activate Away Mode').click();
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
    const ticket = await request.post('/api/orchestration/tasks', {
      data: { workspace_id: hq, description: 'Synthetic busy interval', priority: 2 }
    });
    expect(ticket.ok(), await ticket.text()).toBe(true);
    const execution = request.post('/api/orchestration/tasks/execute', {
      data: { task_id: (await ticket.json()).task.id }
    });
    await button('Confirm this review').click();
    await expect(toggle).toContainText('Other Ori work is running.', { timeout: 10000 });
    await shot('busy');
    expect((await execution).ok()).toBeTruthy();
    await rename(desktop, desktop + '-revoked');
    await expect
      .poll(
        async () => {
          const v = await view();
          const p = v.folders[0].progress;
          return !!p && p.remaining > 0 && p.remaining < p.total;
        },
        { timeout: 180000, intervals: [1000] }
      )
      .toBeTruthy();
    // The overlay has read the first block of the next document and
    // cannot return it to the parser until the monitor cancels the read.
    await expect
      .poll(() => readFile(join(home, 'reading'), 'utf8').catch(() => ''))
      .toBe('in flight');
    await expect(toggle).toHaveText(/Active/, { timeout: 10000 });
    await shot('switch-active');
    await writeFile(marker, 'input', { flag: 'wx' });
    await wait('paused');
    await expect(button('Resume')).toBeVisible({ timeout: 10000 });
    await expect(panel).toContainText('2033-10-04');
    await shot('interrupted');
    return;
  }
  if (step === 'report') {
    test.setTimeout(240000);
    await expect
      .poll(async () => (await view()).state, { timeout: 180000, intervals: [3000] })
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
      await expect(panel.locator('.away-lead')).toContainText('3 decisions waiting · 5 checked');
      await expect(panel.getByRole('region', { name: 'Needs you' }).locator('article')).toHaveCount(3);
      await expect(panel.getByLabel('Review history')).toBeVisible();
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
    await expect(
      page.locator('#cockpitCaptureBtn + .saved-links-control + #homeHeadingOut')
    ).toBeVisible();
    await expect(toggle).toHaveText(/Off/);
    if (mobile) await toggle.click();
    else await button('Heading out').click();
    await expect(toggle).not.toBeChecked();
    await expect(button('Activate Away Mode')).toBeDisabled();
    for (const name of managers)
      await panel.getByRole('checkbox', { name: new RegExp(name) }).check();
    await panel.getByLabel('Read contents locally for Documents').check();
    await shot(mobile ? 'phone-scope' : 'desktop-scope');
    await button('Activate Away Mode').click();
    await expect(keepRunning).toBeChecked({ checked: mobile });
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
  expect((await view()).keep_running).toBe(true);
  // A small manual review may finish before the very first status poll.
  await expect(toggle).toHaveText(/Done/, { timeout: 15000 });
  await shot('phone-done');
  expect(weather).toEqual([]);
  expect((await view()).folders.map(f => f.contents)).toEqual([true, false, false]);
  for (const [path, bytes] of Object.entries(originals))
    expect(await readFile(join(home, path), 'utf8')).toBe(bytes);
});
