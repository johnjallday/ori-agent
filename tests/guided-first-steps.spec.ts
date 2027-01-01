import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { looksModel } from './helpers/looks-model';
import { installLocalCdn } from './helpers/offline-cdn';

// LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
// ./scripts/e2e-fresh.sh --sandbox-env ORI_GUIDED_SANDBOX tests/guided-first-steps.spec.ts
const sandbox = process.env.ORI_GUIDED_SANDBOX;
test.skip(!sandbox, 'Fresh split demo only');
test.describe.configure({ retries: 0, timeout: 95000 });
test('Vault → assistant suggestion → local screenshot cleanup → assistant recap', async ({
  request,
  page,
  baseURL
}) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(root).toMatch(/\/ori-(demo|e2e)\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  expect(pa.state).toBe('needs_hire');
  for (const folder of ['Desktop', 'Downloads', 'Documents']) {
    const path = join(home, folder);
    mkdirSync(path, { recursive: true });
    expect(realpathSync(path)).toBe(path);
  }
  const desk = join(home, 'Desktop');
  const names = Array.from(
    { length: 12 },
    (_, i) => `Screenshot 2026-01-07 at 10.12.${String(i).padStart(2, '0')}.png`
  );
  for (const [i, file] of names.entries()) {
    const png = await page.evaluate(index => {
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 264;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = index % 2 ? '#327d78' : '#233e4a';
      ctx.fillRect(0, 0, 480, 264);
      ctx.font = 'bold 32px sans-serif';
      ctx.fillStyle = '#fff8dc';
      ctx.fillText('Field notes · ' + (index + 1), 35, 95);
      ctx.fillStyle = '#a1dda8';
      for (let n = 0; n < 40; n++)
        ctx.fillRect(36 + n * 10, 147, 5, 22 + Math.sin(index + n / 6) * 21);
      return canvas.toDataURL().split(',')[1];
    }, i);
    const path = join(desk, file);
    writeFileSync(path, Buffer.from(png, 'base64'), { flag: 'wx' });
    if (i < 9) {
      const old = new Date(Date.now() - (i < 5 ? 17 : 10) * 86400000);
      utimesSync(path, old, old);
    }
  }
  writeFileSync(join(desk, 'Leave me alone.pdf'), 'untouched', { flag: 'wx' });
  writeFileSync(join(home, 'Downloads', 'notes.txt'), 'untouched', { flag: 'wx' });
  const original = readdirSync(desk).sort();
  const model = await looksModel(['stand-in-one']);
  const post = async (path: string, data: object) => {
    const res = await request.post(path, { data });
    expect(res.ok(), await res.text()).toBeTruthy();
  };
  try {
    await post('/api/onboarding/skip', {});
    await post('/api/settings/workspace-root', { workspace_root: '' });
    await post('/api/personal-assistant/hire', {
      request_id: randomUUID(),
      if_version: pa.state_version || 0,
      display_name: 'Mira',
      focus_areas: ['plan_my_day']
    });
    await post('/api/settings/system-model', { provider: 'lmstudio', model: 'stand-in-one' });
    await installLocalCdn(page);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const shot = async (name: string) => {
      await page.mouse.move(1, 1);
      await page.screenshot({
        path: join('tasks/evidence-guided-first-steps', name + '.png'),
        animations: 'disabled'
      });
    };
    const api: string[] = [];
    const desktopReads: string[] = [];
    page.on('request', r => {
      const path = new URL(r.url()).pathname;
      if (!path.startsWith('/api/')) return;
      if (r.method() === 'GET' && path.endsWith('/desktop'))
        desktopReads.push(new URL(r.url()).search);
      if (path.endsWith('/everyday-folders')) api.push(r.postDataJSON().action);
      if (/\/(desktop|preview|folder-manager-look)$/.test(path))
        api.push(r.method() + ' ' + path.split('/').pop());
    });
    await page.setViewportSize({ width: 1366, height: 864 });
    await page.goto('/');
    await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
    await page.locator('#personalAssistantHQBuild').click();
    await page.locator('[data-private-start]').click();
    const password = randomUUID();
    await page.locator('#pv-form').getByLabel('Vault password', { exact: true }).fill(password);
    await page.locator('#pv-form').getByLabel('Repeat password', { exact: true }).fill(password);
    await button('Confirm and create').click();
    await expect(page.locator('.home-categories[open]')).toContainText('Personal Vault ready', {
      timeout: 15000
    });
    await button('Skip for now').click();
    await button('First steps').click();
    await button('Other first steps').click();
    const discover = page.getByRole('button', { name: /^Discover on my/ });
    await expect(discover).toBeVisible({ timeout: 15000 });
    await shot('01-vault');
    expect(api).not.toContain('scan');
    await discover.click();
    await button('Allow one scan').click();
    const picks = page.locator('dialog.first-discovery[open]');
    await button('Clear all').click({ timeout: 20000 });
    for (const name of [/^Downloads/, /^Documents/, /^Desktop/])
      await picks.getByRole('checkbox', { name }).check();
    await button('Review 3 choices').click({ timeout: 20000 });
    await button('Link 3 folders').click();
    const panel = page.locator('dialog.first-discovery[open]');
    await panel
      .getByRole('textbox', { name: 'Desktop organizer name' })
      .fill('Luna Rose', { timeout: 20000 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await button('Hire 3 managers').click();
    const guide = page.locator('.first-guided[open]');
    await expect(guide).toContainText('12 of the 13 loose files', { timeout: 20000 });
    await shot('02-suggestion');
    await guide.getByText('Why this idea?').click();
    await expect(guide).toContainText('local names');
    await guide.getByText('Why this idea?').click();
    expect(api.filter(x => x === 'scan')).toHaveLength(1);
    expect(api).not.toContain('GET desktop');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await button('Review screenshots with Luna Rose').click();
    const bench = page.locator('dialog.desktop-guided[open]');
    await expect(bench).toContainText('Luna Rose', { timeout: 15000 });
    await expect(bench).toContainText('Older · 9');
    await expect(bench).toContainText('Recent · 3');
    await expect(bench).not.toContainText('Leave me alone');
    await expect(bench.locator('input:checked')).toHaveCount(0);
    await shot('03-desktop');
    expect(desktopReads).toEqual(['?view=screenshots']);
    expect(api).not.toContain('POST preview');
    const checks = bench.locator('.desktop-row input');
    await checks.first().check();
    await checks.nth(1).check();
    await button('Compare two').click();
    await expect(bench.locator('.desk-compare img')).toHaveCount(2);
    await shot('04-compare');
    await button('Back to review').click();
    await expect(bench).toContainText('2 selected');
    await button('Move to…').click();
    await expect(bench).toContainText('In Desktop → Files');
    await button('Cancel').click();
    await expect(bench).toContainText('2 selected');
    await button('Send to Trash').click();
    await expect(button('Confirm: Send to Trash')).toBeVisible();
    await expect(bench.locator('li')).toHaveCount(2);
    await shot('05-confirm');
    await button('Cancel').click();
    await expect(bench).toContainText('2 selected');
    await button('Keep on Desktop').click();
    await button('Confirm: Keep on Desktop').click();
    await expect(bench).toContainText('Cleanup summary');
    await shot('06-summary');
    await button('Review 7 more older screenshots').click();
    await expect(bench).toContainText('Kept · 2');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
    await shot('07-mobile');
    await checks.last().scrollIntoViewIfNeeded();
    await expect(checks.last()).toBeInViewport();
    await bench.locator('.desk-day input').last().check();
    await expect(bench.locator('.desktop-row input:checked')).toHaveCount(5);
    await button('Recent · 3').click();
    await expect(bench.locator('input:checked')).toHaveCount(0);
    await button('Kept · 2').click();
    await expect(checks).toHaveCount(2);
    expect(await bench.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
      1
    );
    await page.setViewportSize({ width: 1366, height: 864 });
    await button('Back to Mira').click();
    await expect(guide).toContainText('Welcome back.', { timeout: 15000 });
    await expect(guide.locator('.first-receipt')).toContainText('Marked to keep2');
    await expect(guide.locator('.first-receipt')).toContainText('Still on Desktop12');
    await expect(button('Resume Desktop review · 7 older')).toBeVisible();
    await shot('08-return');
    await button('Choose reply style').click();
    await expect(panel.getByRole('radio')).toHaveCount(4);
    await button('Skip for now').click();

    // A delayed retry cannot overlap another read and replace a newer review.
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    await page.route('**/directories/*/desktop?view=screenshots', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      reads++;
      if (reads === 1) return route.fulfill({ status: 409, json: {} });
      if (reads === 2) await held;
      return route.continue();
    });
    await button('Resume Desktop review · 7 older').click();
    const retry = button('Try again');
    try {
      await retry.dblclick({ timeout: 10000 });
      await expect(retry).toBeDisabled();
    } finally {
      release();
    }
    await expect(checks).toHaveCount(7);
    expect(reads).toBe(2);
    await checks.first().check();
    await button('Keep on Desktop').click();
    await button('Confirm: Keep on Desktop').click();
    await expect(bench).toContainText('Cleanup summary');
    // Completed outcomes remain available even if no link can be verified.
    await page.route('**/api/personal-assistant/everyday-folders', route =>
      route.fulfill({ status: 503, json: {} })
    );
    await button('Back to Mira').click();
    await expect(guide.locator('.first-receipt')).toContainText('Marked to keep1');
    await expect(guide).toContainText('couldn’t be verified');
    await expect(guide.locator('.first-capture')).toHaveCount(0);
    await shot('09-interrupted');
    await button('Explore my map').click();
    await expect(guide).toHaveCount(0);
    expect(readdirSync(desk).sort()).toEqual(original);
    expect(api.filter(x => x === 'POST preview')).toHaveLength(2);
    expect(api).not.toContain('POST folder-manager-look');
    // On a second browser with no local Vault selection, setting up via
    // the map lot should lead to the same assistant handoff.
    const alternate = await page.context().browser()!.newContext({ baseURL });
    try {
      const map = await alternate.newPage();
      await installLocalCdn(map);
      await map.goto('/?view=map');
      await map.locator('[data-private-site]').click();
      await map.getByRole('button', { name: 'Set up Personal Vault' }).click();
      await map.getByRole('button', { name: 'Confirm and use this Vault', exact: true }).click();
      await expect(
        map.getByRole('button', { name: 'Scan with Assistant', exact: true })
      ).toBeVisible({
        timeout: 15000
      });
    } finally {
      await alternate.close();
    }
    expect(model.looks).toHaveLength(0);
    expect(model.team).toHaveLength(0);
    // HQ can independently refresh its Daily Brief at startup.
    expect(
      model.other.filter(prompt => !prompt.startsWith('You write a concise daily brief'))
    ).toEqual([]);
  } finally {
    await model.stop();
  }
});
