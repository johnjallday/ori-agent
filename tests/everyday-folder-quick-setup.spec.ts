import { expect, test } from '@playwright/test';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh split-profile wt demo per journey. Point PLAYWRIGHT_BASE_URL at
// that demo and ORI_EVERYDAY_SANDBOX at its printed sandbox directory.
const sandbox = process.env.ORI_EVERYDAY_SANDBOX;
const recovery = process.env.ORI_EVERYDAY_RECOVERY === '1';
const names = ['Documents', 'Downloads', 'Desktop'];
const journey = recovery ? 'returning' : 'fresh';

test.skip(!sandbox, 'requires an explicitly selected, disposable wt demo');
test(`everyday folders: ${journey} owner can decline all exploration`, async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(60000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(realpathSync(sandbox!)).toBe(sandbox);
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const home = join(sandbox!, 'home');
  const api = async (path: string) => (await request.get(`/api/${path}`)).json();
  expect((await api('settings/system-paths')).home_dir).toBe(home);
  expect(realpathSync(home)).toBe(home);
  const assistant = (await api('personal-assistant')).personal_assistant;
  expect(assistant.state).toBe('needs_hire');
  for (const name of names) {
    mkdirSync(join(home, name));
    writeFileSync(join(home, name, 'untouched.txt'), 'unchanged', { flag: 'wx' });
  }
  const post = async (path: string, data: object) => {
    const response = await request.post(`/api/${path}`, { data, headers: { Origin: baseURL! } });
    expect(response.ok(), path).toBe(true);
  };
  await post('onboarding/skip', {});
  await post('settings/workspace-root', { workspace_root: '' });
  const root = join(home, 'Ori Workspaces');
  expect((await api('settings/workspace-root')).effective_workspace_root).toBe(root);
  await post('personal-assistant/hire', {
    request_id: 'everyday-hire',
    if_version: assistant.state_version ?? 0,
    display_name: 'Atlas',
    mandate: 'Keep my week moving.',
    focus_areas: ['plan_my_day']
  });
  await installLocalCdn(page);
  await page.emulateMedia({
    reducedMotion: recovery ? 'reduce' : 'no-preference',
    colorScheme: recovery ? 'dark' : 'light'
  });
  await page.setViewportSize(recovery ? { width: 390, height: 844 } : { width: 1440, height: 960 });
  const reads: string[] = [],
    writes: string[][] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (
      /\/(asking-files|entries|folder-manager-look|scan|monitor|index)$/.test(path) ||
      /\/directories\/[^/]+\/(desktop|preview)$/.test(path)
    )
      reads.push(path);
    // Nothing but Allow and Look again may look through the home folder.
    if (path.endsWith('/everyday-folders') && req.postDataJSON().action === 'scan')
      reads.push('scan');
    if (path.endsWith('/everyday-folders') && req.postDataJSON().action === 'setup') {
      writes.push(Object.keys(req.postDataJSON().selected));
    }
  });
  const card = page.locator('#everydayFolders');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const quick = page.getByRole('button', { name: 'Quick setup', exact: true });
  // Quick setup asks first, every time. Not now is the three folders alone.
  const notNow = async () => {
    await expect(card.locator('h3')).toHaveText(/^Let Ori look at your (Mac|computer)\?$/, {
      timeout: 15000
    });
    await button('Not now').click();
  };
  const shot = async (state: string) =>
    page.screenshot({ path: `tasks/evidence-everyday-folder-quick-setup/${journey}-${state}.png` });
  const workspace = (name: string) =>
    JSON.parse(readFileSync(join(root, name.toLowerCase(), 'workspace.json'), 'utf8'));
  const positions = async () => (await api('workspace-map/layout')).layout.positions;
  await page.goto('/');
  await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
  await page.locator('#personalAssistantHQBuild').click();
  // The Vault welcome now owns the HQ receipt. Quick setup is opt-in.
  await page.getByRole('button', { name: 'Dismiss HQ welcome' }).click();
  await page.reload();
  await quick.click();
  await notNow();
  await expect(button('Set up 3 workspaces')).toBeVisible({ timeout: 15000 });
  await expect(card.locator('input:checked')).toHaveCount(3);
  await shot('welcome');
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  expect(
    await page.evaluate(async () =>
      (
        await (window as any).axe.run('#everydayFolders', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
        })
      ).violations.map((v: any) => v.id)
    )
  ).toEqual([]);
  if (!recovery) {
    await button('Set up 3 workspaces').click();
    // Construction frames HQ alongside the three new workspaces.
    await expect(page.locator('.ws-map-tile.is-just-placed')).toHaveCount(4);
    await shot('reveal');
    await expect(button('Hire 3 managers')).toBeVisible({ timeout: 20000 });
    expect(writes).toEqual([['documents', 'downloads', 'desktop']]);
  } else {
    await card.locator('h3').focus();
    for (const name of names) {
      await page.keyboard.press('Tab');
      await expect(card.locator(`input[value="${name.toLowerCase()}"]`)).toBeFocused();
      await page.keyboard.press('Space');
    }
    await expect(button('Set up 0 workspaces')).toBeDisabled();
    await page.keyboard.press('Tab');
    await expect(card.getByRole('button', { name: /^Look at my (Mac|computer)$/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(button('Maybe later')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.reload();
    await expect(quick).toBeVisible();
    await page.waitForTimeout(1800); // beyond the unsolicited welcome window
    await expect(card).toBeHidden();
    expect(writes).toEqual([]);
    await quick.press('Enter');
    await notNow();
    await card.locator('input[value="downloads"]').uncheck();
    await card.locator('input[value="desktop"]').uncheck();
    // Drop the response AFTER the server has committed the single selection.
    await page.route(
      '**/api/personal-assistant/everyday-folders',
      async route => {
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort();
      },
      { times: 1 }
    );
    await button('Set up 1 workspace').click();
    await expect(button('Retry')).toBeVisible();
    const original = workspace('Documents');
    await shot('interrupted');
    await button('Retry').click();
    await expect(button('Hire 1 manager')).toBeVisible();
    await button('Maybe later').click();
    await button('Explore my map').click();
    const first = await positions();
    await quick.click();
    await notNow();
    await expect(card.locator('input[value="documents"]')).toBeDisabled();
    await expect(card).toContainText('Already connected · Open role');
    const desktop = join(home, 'Desktop');
    renameSync(desktop, desktop + '-away');
    try {
      await button('Set up 2 workspaces').click();
      await expect(button('Retry Desktop')).toBeVisible();
      await shot('partial');
      await expect(card).toContainText('Added: Downloads. Already connected: Documents.');
    } finally {
      renameSync(desktop + '-away', desktop);
    }
    const partial = await positions();
    expect(partial).toMatchObject(first);
    const downloads = workspace('Downloads');
    await button('Retry Desktop').click();
    await expect(button('Hire 3 managers')).toBeVisible();
    expect(await positions()).toMatchObject(partial);
    expect(workspace('Documents')).toEqual(original);
    expect(workspace('Downloads')).toEqual(downloads);
    expect(writes).toEqual([['documents'], ['documents'], ['downloads', 'desktop'], ['desktop']]);
  }
  // Setup, hiring and first-look permission are three independent choices.
  await expect(quick).toBeVisible();
  for (const name of names) expect(workspace(name).agent_instances || []).toEqual([]);
  const managers = await card
    .locator('.everyday-role input[type=text]')
    .evaluateAll(inputs => inputs.map(el => (el as HTMLInputElement).value));
  expect(managers).toHaveLength(3);
  await button('Hire 3 managers').click();
  await expect(button('Review Downloads first look')).toBeVisible({ timeout: 20000 });
  await shot('summary');
  await button('Review Downloads first look').click();
  await expect(button('Allow and start first look')).toBeVisible();
  await shot('permission');
  await button('Not now').click();
  await button('Explore my map').click();
  const saved = await positions();
  const places = names.map(workspace);
  for (const [i, ws] of places.entries()) {
    expect(ws.agent_instances).toMatchObject([{ name: managers[i], entry_point: true }]);
    expect(ws.mcp_bindings).toMatchObject([
      { alias: 'anchor-folder', enabled: false, explicit_access: true }
    ]);
    expect(ws.tasks || []).toEqual([]);
    expect(saved[ws.id]).toBeDefined();
    await expect(page.locator(`.ws-map-tile[data-ws-id="${ws.id}"]`)).toBeVisible();
  }
  expect(new Set(places.map(ws => JSON.stringify(saved[ws.id]))).size).toBe(3);
  const dock = await page.locator('#cockpitMap .ws-map-control-dock').boundingBox();
  expect(dock).not.toBeNull();
  for (const tile of await page.locator('.ws-map-tile.is-just-placed').all()) {
    const box = await tile.boundingBox();
    expect(box!.y + box!.height).toBeLessThan(dock!.y);
  }
  await shot('map');
  await expect(quick).toBeHidden();
  await page.reload();
  await expect(page.locator('#homeCockpit')).toHaveAttribute('data-state', 'ready');
  const firstSteps = page.getByRole('button', { name: 'First steps', exact: true });
  await expect(firstSteps).toBeVisible();
  await expect(quick).toBeHidden();
  await firstSteps.click();
  await page.getByRole('button', { name: 'Skip interview' }).click();
  await page.getByRole('button', { name: 'Organize my files' }).click();
  await notNow();
  await expect(card).toContainText('All three workspaces are ready');
  await expect(card.locator('input:disabled')).toHaveCount(3);
  await shot('ready');
  await button('Done').click();
  await page.locator('#personalAssistantClose').click();
  await expect(page.locator('#personalAssistantLauncher')).toBeFocused();
  await expect(quick).toBeHidden();
  expect(await positions()).toEqual(saved);
  expect(names.map(workspace)).toEqual(places);
  expect(reads).toEqual([]);
  for (const name of names) {
    expect(readdirSync(join(home, name))).toEqual(['untouched.txt']);
    expect(readFileSync(join(home, name, 'untouched.txt'), 'utf8')).toBe('unchanged');
  }
});
