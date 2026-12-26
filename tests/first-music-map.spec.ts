import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { installLocalCdn } from './helpers/offline-cdn';

// Start an empty split-profile demo with LM_STUDIO_BASE_URL pointing to the
// stand-in and ORI_FIRST_MUSIC_MAP_SANDBOX set to its disposable directory.
const sandbox = process.env.ORI_FIRST_MUSIC_MAP_SANDBOX;
test.skip(!sandbox, 'Requires an isolated Music setup demo');
test.describe.configure({ retries: 0, timeout: 150000 });
test('six workspaces go up together and six managers walk from HQ, including the Music Base', async ({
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
      page.screenshot({ path: join('tasks/evidence-music-base-link-folders', name + '.png') });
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
    await button('Review 6 workspaces').click();
    await expect(wizard).toContainText('0 linked folders', { timeout: 60000 });
    await button('Download & set up 6 workspaces').click();
    await expect(status).toContainText('Building 6 workspaces', { timeout: 85000 });
    await expect(wizard).toBeHidden();
    await expect(page.locator('.ws-map-struct.is-assembling:visible')).toHaveCount(6);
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
    await expect(page.locator('.is-assembling.is-paused')).toHaveCount(6);
    await shot('10-building');
    await status.getByText('Resume').click();
    await expect(status).toContainText('6 workspaces are ready');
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
    await expect(status).toContainText('6 managers are on their way', { timeout: 15000 });
    const walkers = page.locator('.everyday-walker:visible');
    await expect(walkers).toHaveCount(6);
    await expect(studio.locator('.ws-map-tile-team')).toBeHidden();
    await page.waitForFunction(() =>
      document
        .querySelector('.everyday-walker')
        ?.getAnimations()
        .some(a => Number(a.currentTime) > 760)
    );
    await status.getByText('Pause').click();
    await expect(walkers).toHaveCount(6);
    await shot('11-walking');
    await status.getByText('Resume').click();
    await expect(status).toContainText('6 managers have arrived');
    await expect(wizard).toBeHidden();
    await expect(studio.locator('.ws-map-tile-team')).toBeVisible();
    await expect(studio).toContainText('Lyra');
    await expect(page.locator('.everyday-walker,.is-awaiting-manager')).toHaveCount(0);
    await expect(wizard).toContainText('6 managers joined');
    await button('Skip for now').click();
    await button('Explore my map').click();
    await shot('12-arrivals');
    const list = (await (await request.get('/api/workspaces')).json()).workspaces;
    expect(list).toHaveLength(7);
    const base = list.find((ws: any) => ws.kind === 'group');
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
