import { test, expect } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { makeZip } from './helpers/make-zip.mjs';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

// Set ORI_UI_SANDBOX and PLAYWRIGHT_BASE_URL to the values printed by wt demo.
const sandbox = process.env.ORI_UI_SANDBOX;
test.skip(!sandbox, 'Only on a fresh isolated demo.');
test('only selected stars reach the same review and library as Saved', async ({
  request,
  baseURL,
  page
}) => {
  expect(process.env.PLAYWRIGHT_BASE_URL).toBe(baseURL);
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const settings = await (await request.get('/api/settings/workspace-root')).json();
  expect(settings.default_workspace_root).toBe(join(realpathSync(sandbox!), 'Ori Workspaces'));
  const snapshot = async () => (await (await request.get('/api/saved-links')).json()).places ?? [];
  expect(await snapshot()).toHaveLength(0);
  await installLocalCdn(page);
  await skipOnboarding(page);
  const sent: string[] = [];
  page.on('request', req => {
    sent.push(req.url());
    if (req.postData()) sent.push(req.postData()!);
  });
  const coffee = 'https://www.google.com/maps?cid=12345';
  const star = (Title: string, url: string) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [11.122, 32.331] },
    properties: { Title, 'Google Maps URL': url, Location: { Address: 'PRIVATE_ADDRESS' } }
  });
  const text = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      star('Café Vista', coffee),
      star('Green Park', 'https://www.google.com/maps?cid=12346'),
      star('BAD_URL', 'https://example.org/')
    ]
  });
  const archive = makeZip([
    { name: 'Takeout/Maps (your places)/Saved Places.json', text },
    { name: 'Takeout/Maps (your places)/Reviews.json', text: 'PRIVATE_REVIEW', crc: 42 },
    {
      name: 'Takeout/Saved/Coffee.csv',
      text: `Title,Note,URL\nCafé Vista,Try the tea,${coffee}\n`
    },
    { name: 'Takeout/Saved/Other.csv', text: 'PRIVATE_UNSELECTED', crc: 42 }
  ]);
  const shot = async (label: string) =>
    page.screenshot({ path: `tasks/evidence-my-places-starred/${label}.png` });
  await page.goto('/');
  await page.locator('[data-saved-links="library"]').click();
  const dialog = page.locator('#savedLinksModal');
  await dialog.locator('[data-pane-button="places"]').click();
  const open = dialog.locator('[data-import-button]');
  await open.click();
  const panel = dialog.locator('[data-import]');
  const chooser = panel.locator('input[type=file]');
  const cancel = panel.getByRole('button', { name: 'Cancel' });
  const label = 'Saved Places.json';
  await chooser.setInputFiles({
    name: label,
    mimeType: 'application/json',
    buffer: Buffer.from('{}')
  });
  await expect(panel.getByText(/isn’t a Starred places export/)).toBeVisible();
  await chooser.setInputFiles({
    name: label,
    mimeType: 'application/json',
    buffer: Buffer.from(text)
  });
  await expect(panel.getByText(/Stars become a collection/)).toBeVisible();
  await expect(panel.getByText(/Missing or invalid/)).toBeVisible();
  await cancel.click();
  expect(await snapshot()).toHaveLength(0);
  const choose = async (stage: string) => {
    await open.click();
    await chooser.setInputFiles({
      name: 'Saved.zip',
      mimeType: 'application/zip',
      buffer: archive
    });
    await expect(panel.getByRole('checkbox')).toHaveCount(3);
    const stars = panel.getByRole('checkbox', { name: /Starred places/ });
    await expect(stars).not.toBeChecked();
    await stars.press('Space');
    await panel.getByRole('checkbox', { name: 'Coffee' }).check();
    await shot(stage);
    await panel.getByRole('button', { name: 'Read the ticked lists' }).click();
    await expect(panel.getByText('Check what comes over')).toBeVisible();
  };
  await choose('lists');
  await cancel.click();
  expect(await snapshot()).toHaveLength(0);
  await choose('selected');
  await expect(panel.getByText(/also in a list above/)).toBeVisible();
  await shot('review');
  await panel.getByRole('button', { name: 'Save 2' }).click();
  await expect(panel).toBeEmpty();
  const kept = await snapshot();
  expect(kept).toHaveLength(2);
  const cafe = kept.find((p: { name: string }) => p.name === 'Café Vista');
  expect(cafe.collections.map((c: { name: string }) => c.name).sort()).toEqual([
    'Coffee',
    'Starred places'
  ]);
  expect(cafe.note).toBe('Try the tea');
  expect(cafe.visited).toBeFalsy();
  expect(cafe.favorite).toBeFalsy();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
  await choose('lists-dark');
  await expect(panel.getByText(/Nothing to save/).first()).toBeVisible();
  await shot('repeat');
  await cancel.click();
  expect(await snapshot()).toEqual(kept);
  expect(sent.filter(value => /^https?:\/\/(?:www\.|maps\.)?google\.com\//.test(value))).toEqual(
    []
  );
  expect(sent.join(' ')).not.toMatch(
    /PRIVATE_|BAD_URL|11\.122|FeatureCollection|Saved Places\.json/
  );
});
