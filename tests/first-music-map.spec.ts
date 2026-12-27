import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { installLocalCdn } from './helpers/offline-cdn';

// Start an empty split-profile demo with LM_STUDIO_BASE_URL pointing to the
// stand-in and ORI_FIRST_MUSIC_MAP_SANDBOX set to its disposable directory.
const sandbox = process.env.ORI_FIRST_MUSIC_MAP_SANDBOX;
test.skip(!sandbox, 'Requires an isolated Music setup demo');
test.describe.configure({ retries: 0, timeout: 150000 });
test('six hires keep grouped animation for the four map buildings, including the Music Base', async ({
  page,
  request,
  baseURL
}) => {
  const { model } = await freshMusicDemo(request, baseURL, sandbox!);
  try {
    await installLocalCdn(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const status = page.locator('[data-creation-map-status]');
    const studio = page.locator('.ws-map-base-building');
    const shot = (name: string) =>
      page.screenshot({ path: join('tasks/evidence-base-first-steps/map', name + '.png') });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const plans: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/personal-assistant/music-base')) plans.push(r.postDataJSON().action);
    });
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    await page.setViewportSize({ width: 1161, height: 930 });
    await page.goto('/?view=map');
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await button('First steps').click();
    const wizard = page.locator('dialog.first-discovery[open]');
    await button('Choose without scanning').click();
    for (const name of [
      /^Downloads/,
      /^Documents/,
      /^Desktop/,
      'Making music',
      'Building software',
      'Planning travel'
    ])
      await wizard.getByRole('checkbox', { name }).check();
    await button('Review 6 choices').click();
    await expect(wizard).toContainText('0 linked folders', { timeout: 60000 });
    await button('Download & set up my map').click();
    await expect(status).toContainText('Building 4 workspaces', { timeout: 85000 });
    await expect(wizard).toBeHidden();
    await expect(page.locator('.ws-map-struct.is-assembling:visible')).toHaveCount(4);
    await expect(
      studio.locator('[data-building-variant=recording].is-assembling')
    ).toBeInViewport();
    await page.waitForFunction(() =>
      document
        .querySelector('.ws-map-base-building [data-build-part=walls]')
        ?.getAnimations()
        .some(a => Number(a.currentTime) > 720)
    );
    await status.getByText('Pause').click();
    await expect(page.locator('.is-assembling.is-paused')).toHaveCount(4);
    await shot('10-building');
    await status.getByText('Resume').click();
    await expect(status).toContainText('4 workspaces are ready');
    await expect(page.locator('.is-assembling,.is-awaiting-build')).toHaveCount(0);
    await expect(button('Hire 6 managers')).toBeVisible({ timeout: 20000 });
    expect(plans).toEqual(['review', 'install', 'create']);

    // Hold just the Music hire to verify the map is already visible and
    // nobody walks or appears in the new portrait slot ahead of confirmation.
    let release!: () => void;
    const wait = new Promise<void>(done => {
      release = done;
    });
    await page.route(
      '**/roles/portfolio_manager',
      async route => {
        await wait;
        await route.continue();
      },
      { times: 1 }
    );
    await button('Hire 6 managers').click();
    try {
      await expect(status).toContainText('Hiring Lyra', { timeout: 15000 });
      await expect(wizard).toBeHidden();
      await expect(page.locator('.everyday-walker')).toHaveCount(0);
      await expect(studio).toHaveClass(/is-awaiting-manager/);
    } finally {
      release();
    }
    await expect(status).toContainText('4 managers are on their way', { timeout: 15000 });
    const walkers = page.locator('.everyday-walker:visible');
    await expect(walkers).toHaveCount(4);
    await expect(studio.locator('.ws-map-tile-team')).toBeHidden();
    await page.waitForFunction(() =>
      document
        .querySelector('.everyday-walker')
        ?.getAnimations()
        .some(a => Number(a.currentTime) > 760)
    );
    await status.getByText('Pause').click();
    await expect(walkers).toHaveCount(4);
    await shot('11-walking');
    await status.getByText('Resume').click();
    await expect(status).toContainText('4 managers have arrived');
    await expect(wizard).toBeHidden();
    await expect(studio.locator('.ws-map-tile-team')).toBeVisible();
    await expect(studio).toContainText('Lyra');
    await expect(page.locator('.everyday-walker,.is-awaiting-manager')).toHaveCount(0);
    await expect(page.locator('.pv-choices')).toBeVisible();
    await button('Explore my map').click();
    await shot('12-arrivals');
    const list = (await (await request.get('/api/workspaces')).json()).workspaces;
    expect(list).toHaveLength(7);
    expect(list.filter((ws: any) => ws.shared_data?.interest_base_v1)).toHaveLength(2);
    for (const row of list.filter((ws: any) => ws.name !== 'My HQ')) {
      expect(row.agent_count).toBe(1);
      expect(row.open_task_count).toBe(0);
    }
    const base = list.find((ws: any) => ws.name === 'Music Production');
    await studio.click();
    await page.waitForURL(
      '**/workspaces/' + encodeURIComponent(base.folder_slug) + '?mode=details'
    );
    await expect(button('Set up my studio')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await model.stop();
  }
});
