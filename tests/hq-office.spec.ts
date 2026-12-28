import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { looksModel } from './helpers/looks-model';

// A fresh split-profile demo only. The managers use a local stand-in.
// LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
//   ./scripts/e2e-fresh.sh --sandbox-env ORI_QUICK_SCAN_SANDBOX tests/hq-office.spec.ts
const sandbox = process.env.ORI_QUICK_SCAN_SANDBOX;
test.skip(!sandbox, 'Requires a fresh isolated demo');
test.describe.configure({ retries: 0, timeout: 180000 });

test('the office previews the real team without starting or acknowledging a look', async ({
  page,
  request,
  baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = await realpath(sandbox!);
  expect(root).toMatch(/\/ori-(demo|e2e)\.[^/]+$/);
  expect((await readFile(join(root, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + (await realpath('.'))
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  for (const path of ['Documents/Lisbon', 'Documents/Portfolio', 'Desktop', 'Downloads'])
    await mkdir(join(home, path), { recursive: true });
  for (const path of [
    'Documents/Lisbon/itinerary.txt',
    'Documents/Portfolio/art.txt',
    'Desktop/shot.png',
    'Downloads/file.txt'
  ])
    await writeFile(join(home, path), 'sample', { flag: 'wx' });
  const model = await looksModel(['stand-in-one', 'stand-in-two']);
  model.talk();
  const evidence = 'tasks/evidence-hq-office';
  await mkdir(evidence, { recursive: true });
  const capture = (name: string) =>
    page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  try {
    page.setDefaultTimeout(12000);
    await installLocalCdn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const path = await freshGuidedHQ(request);
    expect(
      (
        await request.post('/api/settings/system-model', {
          data: { provider: 'lmstudio', model: 'stand-in-one' }
        })
      ).ok()
    ).toBeTruthy();
    expect(
      (await request.post('/api/personal-hq/first-visit-state', { data: { state: 'done' } })).ok()
    ).toBeTruthy();
    await page.goto('/?view=map');
    await page.locator('#cockpitQuickSetup').click();
    const card = page.locator('#everydayFolders');
    const setup = (name: string) => card.getByRole('button', { name, exact: true });
    await setup('Set up 3 workspaces').click();
    await setup('Hire 3 managers').click();
    await expect(setup('Have everyone look around')).toBeVisible();
    await page.locator('#personalAssistantClose').click();
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    const endpoint = '/api/personal-assistant/everyday-folders';
    const actions: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith(endpoint) && r.method() === 'POST')
        actions.push(r.postDataJSON().action);
    });
    const office = page.locator('[data-hq-office]');
    const control = (key: string) => office.locator('[data-office-action="' + key + '"]').first();
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace_id;
    const unread = async () =>
      (
        await (
          await request.post(endpoint, {
            data: { hq, action: 'report' },
            headers: { Origin: new URL(page.url()).origin }
          })
        ).json()
      ).report?.unread;
    // Leave Home before permission. Review and stop, then start from HQ.
    await page.goto(path);
    await expect(office.locator('.office-row')).toHaveCount(3);
    await expect(office).toContainText('Linked folders');
    await expect(control('looks')).toHaveText('Review first look');
    await capture('linked');
    await control('looks').click();
    const looks = page.locator('dialog.office-looks');
    await expect(looks.getByRole('checkbox')).toHaveCount(3);
    await expect(looks).toContainText('Sends');
    await capture('permission');
    await looks.getByRole('button', { name: 'Not now' }).click();
    await expect(looks).toHaveCount(0);
    expect(model.looks).toHaveLength(0);
    expect(actions.filter(a => ['look', 'look_rest', 'scan'].includes(a))).toEqual([]);
    model.hold();
    await control('looks').click();
    await looks.getByRole('button', { name: 'Allow and start' }).click();
    await expect(looks).toContainText('Your team is looking around');
    await looks.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(office).toContainText('Your team is looking around');
    await capture('running');
    model.release();
    await expect(office).toContainText('Your team has a new report', { timeout: 60000 });
    expect(actions.filter(a => a === 'look')).toHaveLength(1);
    expect(await unread()).toBeTruthy();
    actions.length = 0;
    await page.reload();
    await expect(office).toContainText('Team reports');
    await expect(office).toContainText('Atlas');
    await expect(control('notes')).toHaveCount(0);
    await expect(office).toContainText('Your team has a new report');
    await capture('office');
    await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
    expect(
      await page.evaluate(async () =>
        (
          await (window as any).axe.run('.hq-office', {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
          })
        ).violations.map((v: any) => v.id)
      )
    ).toEqual([]);
    await control('brief').click();
    await expect(page.locator('.ws-cmd-modal-panel.is-daily-brief')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(office.locator('.office-room img')).toHaveJSProperty('complete', true);
    expect(
      await office.locator('.office-room img').evaluate((img: HTMLImageElement) => img.naturalWidth)
    ).toBeGreaterThan(0);
    await control('watch').click();
    await expect(office.locator('h3')).toHaveText('Watchtower');
    await capture('watchtower');
    await control('tower').click();
    await expect(page.locator('.ws-cmd-modal-panel.is-station')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(control('tower')).toBeFocused();
    await office.locator('.office-row').filter({ hasText: 'Documents' }).click();
    await expect(office.locator('h3')).toContainText('Documents');
    await expect(office.getByRole('link', { name: 'Open workspace' })).toHaveAttribute(
      'href',
      /^\/workspaces\//
    );
    await capture('documents');
    await control('memory').click();
    await expect(office.getByRole('link', { name: /Assistant memory/ })).toHaveAttribute(
      'href',
      '/profile#personalHQKnowledge'
    );
    await capture('memory');
    await control('hq-memory').click();
    await expect(page.locator('.ws-cmd-modal-panel.is-memory')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(control('hq-memory')).toBeFocused();
    await control('follow').click();
    await expect(office).toContainText('No open follow-ups');
    await control('brief').click();
    await control('customize').click();
    const dialog = page.getByRole('dialog', { name: 'Customize office' });
    await capture('customize');
    await dialog.getByRole('switch').check();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(control('notes')).toHaveCount(0);
    await control('customize').click();
    await dialog.getByRole('switch').check();
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(control('notes')).toBeVisible();
    await page.reload();
    await expect(control('notes')).toBeVisible();
    await expect(office).toContainText('Team reports');
    expect(
      (await (await request.get('/api/personal-assistant/second-brain')).json()).second_brain.status
    ).toBe('not_connected');
    await capture('with-notes');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(control('ask')).toBeInViewport();
    await control('ask').click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    await capture('laptop');
    await page.setViewportSize({ width: 390, height: 844 });
    await capture('phone');
    await control('watch').click();
    await expect(office.locator('h3')).toBeInViewport();
    await capture('phone-reports');
    await control('back').click();
    await page.setViewportSize({ width: 320, height: 660 });
    const launcher = await page.locator('#personalAssistantLauncher').boundingBox();
    const all = await office.getByRole('button', { name: 'View all' }).boundingBox();
    expect(all!.x + all!.width).toBeLessThanOrEqual(launcher!.x);
    expect(await office.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(actions).toContain('report');
    expect(
      actions.filter(a =>
        ['report_seen', 'report_make', 'report_press', 'scan', 'look'].includes(a)
      )
    ).toEqual([]);
    expect(await unread()).toBeTruthy();
    await control('team').click();
    await expect(page.locator('#teamReportCard')).toBeVisible();
    await capture('review-together');
    await page.keyboard.press('Escape');
    await page.goto(path + '?mode=map');
    await expect(page.locator('.ws-cmd-opmap')).toBeVisible();
    await expect(office).toHaveCount(0);
    await page.goto(path);
    await expect(office).toBeVisible();
    await control('follow').click();
    await control('add-follow').click();
    const form = page.getByRole('dialog', { name: 'Add follow-up' });
    await form.getByRole('textbox').fill('Call the gallery');
    await form.getByRole('combobox').selectOption('needs_decision');
    await capture('add-follow-up');
    const response = page.waitForResponse(
      r => r.url().endsWith('/api/personal-hq/followups') && r.request().method() === 'POST'
    );
    await form.getByRole('button', { name: 'Add follow-up' }).click();
    const item = (await (await response).json()).followup;
    expect(item.workspace_id).toBe(hq);
    await expect(office).toContainText('Call the gallery');
    await capture('follow-ups');
    await control('manage').click();
    await expect(page.locator('.workspace-followups-toggle')).toBeFocused();
    await expect(page.locator('.workspace-followups .hq-followup-title').first()).toBeInViewport();
    await capture('manage-follow-ups');
    // Another surface completes it. Returning to HQ must update both views.
    expect(
      (await request.post('/api/personal-hq/followups/complete', { data: { id: item.id } })).ok()
    ).toBeTruthy();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(office).toContainText('No open follow-ups');
    await expect(page.locator('.workspace-followups .hq-followup-title')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    model.release();
    await model.stop();
  }
});
