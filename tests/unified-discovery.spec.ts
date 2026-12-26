import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { looksModel } from './helpers/looks-model';

// LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
// ./scripts/e2e-fresh.sh --sandbox-env ORI_UNIFIED_SANDBOX tests/unified-discovery.spec.ts
const sandbox = process.env.ORI_UNIFIED_SANDBOX;
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join('tasks/evidence-unified-discovery', name + '.png') });
test.skip(!sandbox, 'Requires a fresh disposable split profile');
test.describe.configure({ retries: 0, timeout: 100000 });
let model: Awaited<ReturnType<typeof looksModel>>;
test.beforeAll(async ({ request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  for (const name of ['Music', 'Documents', 'Desktop', 'Downloads', 'Studio']) {
    const path = join(home, name);
    mkdirSync(path, { recursive: true });
    expect(realpathSync(path)).toBe(path);
  }
  for (const file of [
    'Downloads/receipt.txt',
    'Desktop/photo.png',
    'Documents/Notes.txt',
    'Music/take.rpp',
    'Studio/go.mod'
  ])
    writeFileSync(join(home, file), 'unchanged', { flag: 'wx' });
  model = await looksModel(['stand-in-one']);
  await freshGuidedHQ(request);
  const result = await request.post('/api/settings/system-model', {
    data: { provider: 'lmstudio', model: 'stand-in-one' }
  });
  expect(result.ok(), await result.text()).toBeTruthy();
});
test.afterAll(async () => {
  await model?.stop();
});

test('one approved scan, an editable map and team, then a separate first look', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.locator('dialog.first-discovery[open]');
  const pick = (name: RegExp) => panel.getByRole('checkbox', { name });
  const start = () => panel.getByRole('button', { name: /^Discover on my/ }).click();
  const requests: any[] = [];
  const looks: string[] = [];
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    if (r.url().endsWith('/everyday-folders')) requests.push(r.postDataJSON());
    if (r.url().endsWith('/folder-manager-look')) looks.push(r.postDataJSON().agent);
  });
  await page.goto('/?view=map');
  await button('First steps').click();
  await expect(panel).toContainText('I’ll ask for permission');
  await shot(page, '01-welcome');
  await button('Start with Atlas').click();
  const draft = page.locator('#personalAssistantInput');
  await expect(draft).toHaveValue(/Keep my week moving\./);
  // HQ can independently refresh its Daily Brief at startup.
  expect(
    model.other.filter(prompt => !prompt.startsWith('You write a concise daily brief'))
  ).toEqual([]);
  expect(requests.filter(r => r.action === 'scan')).toHaveLength(0);
  await draft.fill('');
  await page.locator('#personalAssistantClose').click();
  await button('First steps').click();
  await start();
  await expect(panel).toContainText('Allow one scan');
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  const accessible = async () =>
    expect(
      await page.evaluate(async () =>
        (
          await (window as any).axe.run('.first-discovery', {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
          })
        ).violations.map((v: any) => v.id)
      )
    ).toEqual([]);
  await accessible();
  await shot(page, '02-approval');
  await button('Choose without scanning').click();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await button('Back').click();
  await start();
  expect(requests.filter(r => r.action === 'scan')).toHaveLength(0);
  await button('Allow one scan').click();
  await expect(panel).toContainText('REAPER', { timeout: 20000 });
  expect(requests).toEqual([{ hq: expect.any(String), action: 'scan' }]);
  await shot(page, '03-discovery');
  for (const name of [
    /^Downloads/,
    /^Documents/,
    /^Desktop/,
    /^Music Production/,
    /^Software Development/
  ])
    await expect(pick(name)).toBeChecked();
  await button('Clear all').click();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await button('Select all').click();
  await page.setViewportSize({ width: 375, height: 720 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await accessible();
  await shot(page, '04-mobile');
  expect(
    await panel.locator('.first-content').evaluate(el => el.scrollWidth - el.clientWidth)
  ).toBeLessThanOrEqual(1);
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'light'));
  await page.setViewportSize({ width: 1366, height: 900 });
  for (const item of await panel.locator('.first-found input').all()) {
    const label = await item.locator('..').innerText();
    if (!/^(Downloads|Documents|Desktop|Software Development)/.test(label.trim()))
      await item.uncheck();
  }
  await pick(/^Documents/).uncheck();
  await button('Review 3 workspaces').click();
  await expect(panel).toContainText('New empty workspace');
  await expect(panel).toContainText('/Downloads');
  await shot(page, '05-review');
  await button('Back').click();
  await expect(pick(/^Documents/)).not.toBeChecked();
  await button('Review 3 workspaces').click();
  // Lose the response after the host has linked both folders. The same
  // setup press can recover the additions without creating duplicates.
  const status = page.locator('[data-creation-map-status]');
  let release: () => void;
  const held = new Promise<void>(resolve => {
    release = resolve;
  });
  await expect(button('Set up 3 workspaces')).toBeVisible();
  await page.route(
    '**/api/personal-assistant/everyday-folders',
    async route => {
      await held;
      expect(route.request().postDataJSON().action).toBe('setup');
      expect((await route.fetch()).ok()).toBeTruthy();
      await route.abort();
    },
    { times: 1 }
  );
  await button('Set up 3 workspaces').click();
  try {
    await expect(panel).toBeHidden();
    await expect(status).toContainText('Setting up your map');
    await expect(page.locator('dialog:modal')).toHaveCount(0);
  } finally {
    release!();
  }
  await expect(panel).toContainText('Couldn’t confirm folder setup');
  await expect(panel).toBeVisible();
  await expect(status).toBeHidden();
  await shot(page, '05-retry');
  await button('Set up 3 workspaces').click();
  const assembling = page.locator('.ws-map-struct.is-assembling');
  await expect(status).toContainText('Building 3 workspaces', { timeout: 20000 });
  await status.getByText('Pause').click();
  await expect(status).toContainText('Downloads · Desktop · Software Development');
  await expect(panel).toBeHidden();
  await expect(page.locator('dialog:modal')).toHaveCount(0);
  await expect(assembling).toHaveCount(3);
  await expect(page.locator('.is-assembling.is-paused:visible')).toHaveCount(3);
  await expect(page.locator('.ws-map-tile.is-awaiting-build')).toHaveCount(0);
  await status.getByText('Resume').click();
  await page.waitForFunction(() => {
    const walls = document.querySelectorAll('.is-assembling [data-build-part="walls"]');
    return (
      walls.length >= 3 &&
      Array.from(walls).every(wall =>
        wall.getAnimations().some(animation => Number(animation.currentTime) > 850)
      )
    );
  });
  await shot(page, '05-construction');
  await expect(panel).toContainText('3 of 3 selected', { timeout: 20000 });
  await expect(panel).toBeVisible();
  await expect(status).toBeHidden();
  await expect(page.locator('.is-assembling,.is-awaiting-build')).toHaveCount(0);
  const setup = requests.filter(r => r.action === 'setup');
  expect(setup).toHaveLength(2);
  expect(setup[1]).toEqual(setup[0]);
  expect(Object.keys(setup[0].selected).sort()).toEqual(['desktop', 'downloads']);
  expect(setup[0].scan).toBeUndefined();
  await button('View map').click();
  await page.reload();
  const denyReview = () =>
    page.route(
      '**/api/personal-assistant/everyday-folders',
      async route => {
        expect(route.request().postDataJSON()).toMatchObject({
          action: 'review',
          first_steps: true
        });
        await route.fulfill({ status: 403 });
      },
      { times: 1 }
    );
  await denyReview();
  await button('First steps').click();
  await expect(panel).toContainText('couldn’t be verified');
  await expect(button('Hire Ada')).toBeEnabled();
  await shot(page, '06-unavailable');
  await button('Try again').click();
  await expect(panel).toContainText('3 of 3 selected');
  await shot(page, '06-team');
  const clerk = panel.getByRole('textbox', { name: 'Downloads mail clerk name' });
  await expect(clerk).toHaveValue('Finn');
  await expect(panel.getByRole('textbox', { name: 'Desktop organizer name' })).toHaveValue('Luna');
  await clerk.fill(' ada ');
  await expect(button('Hire 3 managers')).toBeDisabled();
  await clerk.fill('Finley');
  await pick(/Luna/).uncheck();
  await button('Hire 2 managers').click();
  await expect(status).toContainText('2 managers are on their way', { timeout: 15000 });
  await expect(status).toContainText('Finley · Ada');
  await expect(panel).toBeHidden();
  const walkers = page.locator('.everyday-walker');
  await expect(walkers).toHaveCount(2);
  await page.waitForFunction(() => {
    const walkers = document.querySelectorAll('.everyday-walker');
    return (
      walkers.length === 2 &&
      Array.from(walkers).every(walker =>
        walker.getAnimations().some(animation => Number(animation.currentTime) > 650)
      )
    );
  });
  await status.getByText('Pause').click();
  await expect
    .poll(() => walkers.evaluateAll(nodes => nodes.map(node => node.getAnimations()[0]?.playState)))
    .toEqual(['paused', 'paused']);
  const [a, b] = await walkers.evaluateAll(nodes =>
    nodes.map(node => node.getBoundingClientRect().left)
  );
  expect(Math.abs(a - b)).toBeGreaterThan(50);
  await shot(page, '07-walk');
  await denyReview();
  await status.getByText('Resume').click();
  await expect(page.locator('.pv-choices')).toBeVisible();
  await expect(walkers).toHaveCount(0);
  await expect(page.locator('.is-awaiting-manager')).toHaveCount(0);
  await shot(page, '08-suggestion');
  await expect(page.locator('.first-start')).toContainText('Meet Ada');
  await expect(page.getByText(/Some workspaces couldn’t be verified/)).toBeVisible();
  await expect(button('Add workspaces')).toBeEnabled();
  await button('Explore my map').click();
  await button('First steps').click();
  const first = page.locator('.first-start').filter({ hasText: 'Review access with Finley' });
  await expect(first).toBeVisible();
  await expect(page.locator('.first-start').filter({ hasText: 'Meet Ada' })).toBeVisible();
  await shot(page, '09-first-activity');
  await button('Add workspaces').click();
  await expect(pick(/^Downloads/)).toBeDisabled();
  await expect(pick(/Building software/)).toBeDisabled();
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await shot(page, 'more-workspaces');
  await button('Back to activities').click();
  expect(requests.filter(r => r.action === 'scan')).toHaveLength(1);
  const { workspaces } = await (await request.get('/api/workspaces')).json();
  const ws = (name: string) => workspaces.find((row: any) => row.name === name);
  expect(ws('Documents')).toBeUndefined();
  expect(workspaces.filter((row: any) => row.shape === 'anchored')).toHaveLength(2);
  expect(ws('Software Development')).toMatchObject({
    shape: 'managed',
    agent_count: 1,
    open_task_count: 0
  });
  expect(ws('Software Development').directory_references).toHaveLength(1);
  expect(ws('Downloads')).toMatchObject({ shape: 'anchored', agent_count: 1, open_task_count: 0 });
  expect(ws('Desktop')).toMatchObject({ shape: 'anchored', agent_count: 0, open_task_count: 0 });
  expect(requests.filter(r => r.action === 'hire').map(r => Object.keys(r.hires))).toEqual([
    ['downloads']
  ]);
  await first.click();
  await expect(button('Allow and start first look')).toBeVisible();
  await shot(page, '10-access');
  await button('Maybe later').click();
  await button('Explore my map').click();
  await button('First steps').click();
  await first.click();
  expect(looks).toEqual([]);
  expect(model.looks).toEqual([]);
  expect(requests.every(r => ['scan', 'review', 'setup', 'hire'].includes(r.action))).toBeTruthy();
  const started = page.waitForResponse(r => r.url().endsWith('/folder-manager-look'));
  await button('Allow and start first look').click();
  expect((await started).ok()).toBeTruthy();
  await expect(page).toHaveURL(new RegExp('/workspaces/' + ws('Downloads').folder_slug));
  expect(looks).toEqual(['Finley']);
  await expect.poll(() => model.looks.map(r => r.agent)).toEqual(['Finley']);
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Add workspaces').click();
  await pick(/^Documents/).check();
  await button('Review 1 workspace').click();
  await button('Set up 1 workspace').click();
  await expect(panel).toContainText('1 of 1 selected');
  await expect(panel.getByRole('textbox')).toHaveValue('Arthur');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await button('Hire Arthur').click();
  await page.locator('.first-start').filter({ hasText: 'Review access with Arthur' }).click();
  await expect(page.locator('.pv-sheet[open]')).toContainText('96 file and folder names');
  await shot(page, '11-documents');
  expect(looks).toEqual(['Finley']);
  const approved = page.waitForResponse(r => r.url().endsWith('/folder-manager-look'));
  await button('Allow and start first look').click();
  expect((await approved).ok()).toBeTruthy();
  await expect(page).toHaveURL(/\/workspaces\//);
  await page.goto('/?view=map');
  await button('First steps').click();
  await expect(page.locator('.first-start').filter({ hasText: 'Documents' })).toContainText('Open');
  await expect(page.locator('.first-start').filter({ hasText: 'Review access' })).toHaveCount(0);
  expect(looks).toEqual(['Finley', 'Arthur']);
  expect(requests.filter(r => r.action === 'scan')).toHaveLength(1);
  await page.locator('.first-start').filter({ hasText: 'Meet Ada' }).click();
  await expect(page.locator('.journey-sheet[open]')).toContainText('Let’s plan your next build');
  await shot(page, '12-build');
  expect(readFileSync(join(sandbox!, 'home/Downloads/receipt.txt'), 'utf8')).toBe('unchanged');
  expect(readFileSync(join(sandbox!, 'home/Music/take.rpp'), 'utf8')).toBe('unchanged');
});
