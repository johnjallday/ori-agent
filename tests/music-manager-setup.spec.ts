import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { freshMusicDemo } from './helpers/music-demo';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_MUSIC_LINKS_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split-profile Music demo');
test.describe.configure({ retries: 0, timeout: 180000 });

test('Add Base reviews Music and opens only the verified Base', async ({
  request,
  page,
  baseURL
}) => {
  const { model } = await freshMusicDemo(request, baseURL, sandbox!);
  try {
    await installLocalCdn(page);
    const shots = process.env.ORI_MUSIC_LINKS_SHOTS || 'tasks/evidence-manager-guided-base-setup';
    const shot = (name: string) =>
      page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    const plans: string[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/personal-assistant/music-base')) plans.push(r.postDataJSON().action);
    });
    await page.goto('/?view=map');
    await expect(button('First steps')).toBeVisible();
    await button('Add Base').click();
    await button('Writing').click();
    await expect(page.locator('#addBaseDialog input')).toHaveValue('Writing');
    await shot('add-base');
    expect(plans).toEqual([]);
    await page.locator('#addBaseDialog [data-music-base]').focus();
    await page.keyboard.press('Enter');
    const wizard = page.locator('dialog.first-discovery[open]');
    await expect(wizard).toContainText('0 linked folders', { timeout: 35000 });
    await shot('plugin-review');
    expect(plans).toEqual(['review']);
    const options = '**/api/workspace-team-options';
    await page.route(options, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), models: [] } });
    });
    await button(/^(Download & set up|Create) Base$/).click();
    await expect(wizard).toContainText('Meet your manager', { timeout: 75000 });
    await expect(wizard).toContainText('Choose a default model');
    await expect(wizard.getByRole('button', { name: /^Hire/ })).toHaveCount(0);
    await shot('missing-model');
    await page.unroute(options);
    await page.reload();
    await expect(button('First steps')).toBeVisible();
    await button('Add Base').click();
    await page.locator('#addBaseDialog [data-music-base]').click();
    await expect(button('Hire Lyra')).toBeVisible();
    await expect(wizard).toContainText('Music Portfolio Manager');
    await shot('hire');
    await button('Hire Lyra').click();
    await expect(button('Set up my studio')).toBeVisible({ timeout: 25000 });
    await shot('welcome');
    await button('Set up my studio').click();
    await page.getByText('Why this step?', { exact: true }).click();
    const links = page.locator('dialog.music-links[open]');
    await expect(links).toContainText('Listing songs is optional');
    await expect(button('Ask Lyra')).toBeVisible();
    await shot('explain-folders');
    await button('Finish later').click();
    await expect(button('Continue setup')).toBeVisible();
    expect(plans.at(-1)).toBe('create');
    await page.goto('/?view=map');
    await expect(button('First steps')).toBeVisible();
    await button('Add Base').click();
    await page.locator('#addBaseDialog [data-music-base]').click();
    await expect(button('Open Music Base')).toBeVisible();
    expect(plans.filter(action => action === 'create')).toHaveLength(1);
    await button('Open Music Base').click();
    await expect(button('Continue setup')).toBeVisible();
  } finally {
    await model.stop();
  }
});
