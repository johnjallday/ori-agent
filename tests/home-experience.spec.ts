import { expect, test, type APIResponse } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Opt in only on a fresh wt demo. The fixture declares no service or page.
// ./scripts/e2e.sh --env ORI_BASE_FIXTURE=1 tests/home-experience.spec.ts
test.skip(process.env.ORI_BASE_FIXTURE !== '1', 'requires a disposable Base fixture demo');
const shots = process.env.ORI_BASE_SHOTS || 'test-results/base';
const headers = { 'X-Requested-With': 'XMLHttpRequest' };

async function json(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), text).toBeTruthy();
  return JSON.parse(text);
}

// Component check only. The linked-folder flow must still run with its real
// provider. The package inspector and plan projection are tested in Go.
test('setup renders a local introduction before the native disclosure', async ({ page }) => {
  const root = resolve('internal/plugin/testdata/writing-base');
  const manifest = JSON.parse(readFileSync(resolve(root, '.ori-plugin/plugin.json'), 'utf8'));
  const { artwork, setup_intro: intro } = manifest.assistant_program_homes[0].experience;
  const data = readFileSync(resolve(root, 'artwork/paper.png'));
  expect(createHash('sha256').update(data).digest('hex')).toBe(artwork.sha256);
  await page.route('**/writing-preview', route =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/css/home-experience.css"><main></main>'
    })
  );
  await page.goto('/writing-preview');
  await page.evaluate(
    async payload => {
      const moduleURL = '/js/modules/music-home-review.js';
      const { renderBaseSetupPlan } = await import(moduleURL);
      renderBaseSetupPlan(document, document.querySelector('main'), {
        plan: { intro: payload, access: 'Only the owner can review folder access.' }
      });
    },
    { ...intro, alt: artwork.alt, artwork: data.toString('base64') }
  );
  const section = page.locator('main > .home-experience-intro:first-child');
  await expect(section.getByRole('heading', { name: intro.title })).toBeVisible();
  await expect(section.getByRole('listitem')).toHaveText(intro.benefits);
  await expect(section.getByRole('img', { name: artwork.alt })).toHaveJSProperty(
    'naturalWidth',
    640
  );
  await expect(page.locator('main iframe, main script, main a, main button')).toHaveCount(0);
  await expect(page.getByText('Only the owner can review folder access.')).toBeVisible();
  mkdirSync(shots, { recursive: true });
  for (const width of [780, 390]) {
    await page.setViewportSize({ width, height: 840 });
    expect(await section.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await section.screenshot({ path: shots + '/writing-intro-' + width + '.png' });
  }
});

test('a writing Base gets only its approved native panels and falls back when disabled', async ({
  page,
  request,
  baseURL
}) => {
  expect(new URL(baseURL!).hostname).toBe('localhost');
  mkdirSync(shots, { recursive: true });
  const post = async (url: string, data: object = {}) =>
    json(await request.post(url, { headers, data }));
  const get = async (url: string) => json(await request.get(url));
  const source = resolve('internal/plugin/testdata/writing-base');
  const packages = await get('/api/plugins');
  expect(packages.plugins || [], 'use a fresh disposable demo').toHaveLength(0);
  await post('/api/onboarding/skip');
  await post('/api/plugins/install', { source, confirm: true });
  await post('/api/plugins/writing-base/enable');
  const base = '/api/workspaces/group-templates';
  const { group_templates: templates } = await get(base);
  const fixture = templates.find(
    (t: { provider?: { plugin_id: string } }) => t.provider?.plugin_id === 'writing-base'
  );
  expect(fixture, JSON.stringify(templates)).toBeTruthy();
  let id = fixture.home?.workspace_id;
  if (!id) {
    const input = {
      group_template_id: fixture.id,
      revision: fixture.revision,
      name: fixture.proposed_group_name
    };
    const { group_template_review: review } = await post(base + '/review', input);
    const { group_template: home } = await post(base + '/commit', {
      ...input,
      group_review_token: review.review_token,
      idempotency_key: 'writing-base-fixture'
    });
    id = home.home_workspace_id;
  }
  const { folders } = await get('/api/workspaces');
  const workspace = folders.find((item: { id: string }) => item.id === id);
  const route = '/api/workspaces/' + id + '/assistant-program/experience';
  const { experience } = await get(route);
  expect(experience?.overview?.team).toBe('Your editors');
  expect(experience.library.total).toBe(0);
  expect(JSON.stringify(experience)).not.toMatch(
    /system_prompt|paper\.png|entry_asset|installation_dir/
  );
  await page.goto('/workspaces/' + workspace.folder_slug + '?mode=details');
  const panel = page.locator('.ws-cmd-overview.home-experience');
  await expect(panel.getByRole('heading', { name: 'Welcome back to your desk' })).toBeVisible();
  await expect(panel.getByText('No manuscripts yet.')).toBeVisible();
  await expect(panel.locator('iframe,script')).toHaveCount(0);
  await expect(panel.getByRole('img', { name: 'A notebook and pencil' })).toHaveJSProperty(
    'naturalWidth',
    640
  );
  await expect(panel.getByRole('heading', { name: /Your editors/ })).toBeVisible();
  for (const [width, height, theme] of [
    [1410, 900, 'dark'],
    [390, 844, 'light']
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      theme => document.documentElement.setAttribute('data-bs-theme', theme),
      theme
    );
    await expect
      .poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
      .toBe(true);
    await page.screenshot({
      path: shots + '/writing-' + theme + '.png',
      fullPage: true,
      animations: 'disabled'
    });
  }
  await page.setViewportSize({ width: 1410, height: 900 });
  const map = page.locator('[data-cmd-view-mode="map"]').first();
  await map.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  await page.locator('[data-cmd-view-mode="details"]').first().click();
  await expect(panel).toBeVisible();
  await post('/api/plugins/writing-base/disable');
  expect((await get(route)).experience).toBeNull();
  await page.reload();
  await expect(page.locator('.ws-cmd-overview')).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Linked workspaces' })).toBeVisible();
  await expect(page.getByText('Integration', { exact: true }).first()).toBeVisible();
  await page.screenshot({
    path: shots + '/writing-disabled.png',
    fullPage: true,
    animations: 'disabled'
  });
});
