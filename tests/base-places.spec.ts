import { expect, test, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { client } from './helpers/music-shortlist-base';
import { installLocalCdn } from './helpers/offline-cdn';

// A fresh split-profile wt demo, with the server and screenshot fixtures
// confined to the current checkout's own sandbox.
const sandbox = process.env.ORI_BASE_PLACES_SANDBOX;
test.skip(!sandbox, 'Needs an isolated split-profile demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-places/' + name + '.png',
    animations: 'disabled'
  });
const control = (page: Page, key: string) => page.locator('[data-room-control="' + key + '"]');
const room = (page: Page) => page.locator('.base-room');
const press = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true }).press('Enter');

test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const { get } = client(request);
  expect((await get('/api/settings/system-paths')).home_dir).toBe(join(root, 'home'));
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 960 });
  page.setDefaultTimeout(10000);
});

async function newBase(page: Page, name: string) {
  await page.goto('/?view=map');
  await page.locator('#cockpitAddBaseBtn').click();
  const form = page.locator('#addBaseDialog');
  await form.locator('[name="baseName"]').fill(name);
  await form.getByRole('button', { name: 'Create Base' }).click();
  await expect(page.locator('[data-cmd-view-mode="details"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(room(page)).toBeVisible();
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('No projects yet');
  await expect(page.locator('.music-base-collected')).toContainText('(0)');
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}

async function save(page: Page, action: string, name: string, address = '') {
  await room(page).getByRole('button', { name: action, exact: true }).click();
  const sheet = page.locator('dialog.music-collected[open]');
  if (address) await sheet.getByLabel('Web address').fill(address);
  await sheet.getByLabel('Title').fill(name);
  await sheet.locator('[type=submit]').press('Enter');
  await expect(sheet).toHaveCount(0);
  await expect(
    page
      .locator('.interest-base')
      .getByRole('button', { name: new RegExp(name) })
      .first()
  ).toBeVisible();
}

test('a solo study keeps the first idea and returns keyboard focus from the small room', async ({
  page,
  request
}) => {
  const { get, post } = client(request);
  await post('/api/onboarding/skip', {});
  const { default_workspace_root } = await get('/api/settings/workspace-root');
  await post('/api/settings/workspace-root', { workspace_root: default_workspace_root });
  const id = await newBase(page, 'Photography');
  expect(id).toBeTruthy();
  await expect(room(page).locator('img')).toHaveJSProperty('complete', true);
  expect(
    await room(page)
      .locator('img')
      .evaluate((el: HTMLImageElement) => el.naturalWidth)
  ).toBeGreaterThan(0);
  await shot(page, '01-study');
  await control(page, 'in').click();
  await expect(control(page, 'reset')).toHaveText('125%');
  await control(page, 'reset').click();
  await control(page, 'spot-cabinet').press('Enter');
  await expect(room(page).locator('.base-room-side')).toContainText('No projects yet');
  await control(page, 'link-board').press('Enter');
  await save(page, 'Add idea', 'Morning reflections');
  await expect(page.locator('.music-base-collected li button')).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await control(page, 'spot-board').press('Enter');
  const panel = page.locator('dialog.base-room-sheet[open]');
  await expect(panel).toContainText('Morning reflections');
  await shot(page, '02-pinboard');
  await page.keyboard.press('Escape');
  await expect(control(page, 'spot-board')).toBeFocused();
  await page.reload();
  await expect(page.locator('.music-base-collected')).toContainText('Morning reflections');
  const notes = (await get('/api/workspaces/' + id + '/notes')).notes;
  expect(notes).toHaveLength(1);
  expect(notes[0].tags).toContain('owner-only');
  expect((await get('/api/workspaces/' + id + '/roles')).roles.filled_count).toBe(0);
});

const mode = (page: Page, key: string) =>
  page.locator('[data-cmd-view-mode="' + key + '"]').click();
const back = (page: Page) => page.getByRole('link', { name: 'Back to Base', exact: true }).click();

test('focus, independent copies and explicit Travel survive lost replies', async ({
  page,
  request
}) => {
  const { get } = client(request);
  const opened: string[] = [];
  page.on('request', req => {
    if (req.url().includes('example.com/')) opened.push(req.url());
  });
  for (const travel of [false, true]) {
    if (!travel) await page.goto('/workspaces/photography?mode=details');
    const id = travel
      ? await newBase(page, 'Travel')
      : (await page.locator('body').getAttribute('data-interest-base'))!;
    const api = '/api/workspaces/' + id;
    const originals = async () => (await get(api + '/notes')).notes;
    const children = async () =>
      (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === id);
    const look = control(page, 'appearance');
    await expect(look).toHaveValue('study');
    if (travel) {
      await look.selectOption('travel');
      await expect(control(page, 'link-shelf')).toHaveText('Saved places');
      await save(page, 'Add trip idea', 'Walk along the river');
    }
    await save(page, 'Save link', 'Sunrise times', 'https://example.com/dawn');
    const names = travel
      ? ['Cliff walk', 'Pilot house', 'Ferry pier']
      : ['Window light', 'Lens notes', 'A long label ' + 'through the viewfinder '.repeat(4)];
    await control(page, 'spot-shelf').click();
    for (const name of names)
      await save(page, travel ? 'Save place' : 'Save resource', name.trim());
    const shelf = page.locator('.base-shelf');
    for (const name of names.slice(0, 2)) {
      const pin = shelf.getByRole('button', { name: 'Pin to Current focus · ' + name });
      await pin.click();
      await expect(
        shelf.getByRole('button', { name: 'Remove from Current focus · ' + name })
      ).toBeVisible();
    }
    await shot(page, travel ? '05-places' : '03-bookshelf');
    await page.reload();
    await control(page, 'spot-desk').press('Enter');
    const desk = page.locator('.base-focus');
    await expect(desk.locator('li')).toHaveCount(2);
    await expect(desk).toContainText(names[0]);
    await expect(desk).toContainText(names[1]);
    expect(await children()).toEqual([]);
    const before = await originals();
    expect(before).toHaveLength(5);
    expect(before.every((n: any) => n.tags.includes('owner-only'))).toBeTruthy();
    await shot(page, travel ? '06-travel-desk' : '04-focus');
    const review = page.locator('dialog.music-project[open]');
    const project = travel ? 'Coastal trip' : 'Light study';
    const start = async () => {
      await desk.getByRole('button', { name: names[0], exact: true }).press('Enter');
      await page
        .locator('dialog.music-collected[open]')
        .getByRole('button', { name: 'Start project' })
        .click();
      await expect(review.getByLabel(new RegExp(names[0]))).toBeChecked();
      await expect(review.getByRole('checkbox', { checked: true })).toHaveCount(1);
      await review.getByLabel('Workspace name').fill(project);
      await review.getByRole('button', { name: 'Review choices' }).click();
      await expect(review).toContainText('Copies · 1');
    };
    await start();
    await review.getByRole('button', { name: 'Cancel' }).click();
    expect(await children()).toEqual([]);
    await mode(page, 'map');
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('0 workspaces');
    await mode(page, 'details');
    await control(page, 'link-desk').click();
    await start();
    await page.route(
      '**/assistant-program/project/confirm',
      async route => {
        const response = await route.fetch();
        expect(response.ok(), await response.text()).toBeTruthy();
        await route.abort();
      },
      { times: 1 }
    );
    await review.getByRole('button', { name: 'Create workspace' }).click();
    await expect(review.getByRole('alert')).toContainText('Retry');
    const created = await children();
    expect(created).toHaveLength(1);
    await shot(page, travel ? '08-trip-retry' : '07-retry');
    await review.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-workspace-id', created[0].id);
    expect(await children()).toHaveLength(1);
    const copies = (await get('/api/workspaces/' + created[0].id + '/notes')).notes;
    expect(copies.map((n: any) => n.name)).toEqual([names[0]]);
    expect(before.some((n: any) => n.id === copies[0].id)).toBeFalsy();
    await back(page);
    await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText(project);
    await expect(page.locator('[data-destination="' + created[0].id + '"]')).toHaveCount(1);
    await control(page, 'link-desk').click();
    await expect(desk.locator('li')).toHaveCount(2);
    if (travel) {
      await look.selectOption('study');
      await expect(control(page, 'link-shelf')).toHaveText('Resources');
      await expect(desk.locator('li')).toHaveCount(2);
      await look.selectOption('travel');
      await expect(control(page, 'link-shelf')).toHaveText('Saved places');
      await desk.getByRole('button', { name: 'Remove from Current focus · ' + names[1] }).click();
      await expect(desk.locator('li')).toHaveCount(1);
    }
    expect(await originals()).toEqual(before);
  }
  expect(opened).toEqual([]);
});
