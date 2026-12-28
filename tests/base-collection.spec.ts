import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';

const sandbox = process.env.ORI_COLLECTION_SANDBOX;
const evidence = 'tasks/evidence-base-collection-setup';
test.skip(!sandbox, 'Requires an isolated split-profile wt demo');
baseManagerModels();

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  expect(
    await page
      .locator('dialog[open]')
      .evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
  ).toBeTruthy();
}

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = await sandboxHome(request, root);
  expect(home).toBe(join(root, 'home'));
  const { post } = client(request);
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: join(home, 'Ori Workspaces') });
  await post('/api/settings/system-model', { provider: 'lmstudio', model: 'stand-in-one' });
  await installLocalCdn(page);
  page.setDefaultTimeout(10000);
});

async function addBase(page: Page, code = false) {
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).press('Enter');
  const dialog = page.locator('#addBaseDialog');
  const name = (code ? 'Workshop ' : 'Home Projects ') + randomUUID().slice(0, 5);
  if (code) {
    const preset = dialog.getByRole('button', { name: 'Software Development' });
    await preset.press('Enter');
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
  }
  await dialog.getByLabel('Base name').fill(name);
  if (code) await shot(page, '01-interest');
  await dialog.getByLabel('Base name').press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base .base-offer')).toBeVisible();
  return '/api/workspaces/' + (await page.locator('body').getAttribute('data-interest-base'));
}

test('a selected interest follows the Base independently of name and appearance', async ({
  page
}) => {
  await addBase(page, true);
  const pick = page.locator('[data-room-control=interest]');
  await expect(pick).toHaveValue('code');
  await shot(page, '01-saved');
  for (const choice of ['', 'code']) {
    const saved = page.waitForResponse(r => r.url().endsWith('/collected/room') && r.ok());
    await pick.selectOption(choice);
    await saved;
    await page.reload();
    await expect(pick).toHaveValue(choice);
    await expect(page.locator('[data-room-control=appearance]')).toHaveValue('study');
  }
});
