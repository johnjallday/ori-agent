import { expect, test, type Page } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  client,
  seedMusicBase,
  findBase,
  rememberScan,
  changedFiles
} from './helpers/music-shortlist-base';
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

const mapStatus = (page: Page) =>
  page.evaluate(() => {
    const map = (window as any).OriWorkspaceMap;
    return { ...map.getCamera(), selected: map.getSelectedId(), scope: map.getScopeGroupId() };
  });

async function checkMapReturn(page: Page, child: string, name: string) {
  const tile = page.locator('.ws-map-tile[data-ws-id="' + child + '"]');
  const canvas = page.locator('.ws-map-canvas');
  await expect(tile).toBeVisible();
  await page.waitForFunction(
    () => (window as any).OriWorkspaceMap.getLayoutState().status === 'ready'
  );
  const initial = await mapStatus(page);
  await page.locator('[data-map-zoom-in]').click();
  await expect.poll(async () => (await mapStatus(page)).zoom).toBeGreaterThan(initial.zoom);
  await canvas.press('ArrowRight');
  await expect.poll(async () => (await mapStatus(page)).centerX).not.toEqual(initial.centerX);
  await tile.click();
  await expect.poll(async () => (await mapStatus(page)).selected).toBe(child);
  const state = await mapStatus(page);
  await shot(page, name);
  await tile.press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', child);
  await back(page);
  await expect(tile).toBeVisible();
  await expect.poll(() => mapStatus(page)).toEqual(state);
  await page.reload();
  await expect(tile).toBeVisible();
  await expect.poll(() => mapStatus(page)).toEqual(state);
}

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
    const sites = page.locator('[data-base-landmark]');
    await expect(sites).toHaveText(
      travel ? ['Saved places', 'Trip ideas & links'] : ['Resources', 'Ideas & links']
    );
    await expect(page.locator('.ws-map-tile')).toHaveCount(0);
    await shot(page, travel ? '18-travel-empty' : '17-study-empty');
    await sites.first().press('Enter');
    await expect(page.locator('.base-room-side .base-shelf')).toContainText(names[0]);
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
    await mode(page, 'map');
    await expect(sites).toHaveCount(2);
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('1 workspace');
    await checkMapReturn(page, created[0].id, travel ? '20-trip' : '19-study-project');
  }
  expect(opened).toEqual([]);
});

// This journey runs in a separate fresh demo with the reviewed Music and
// REAPER packages enabled, matching the Music Library First fixture.
test('studio lists and stars a song without accepting detail reads', async ({ page, request }) => {
  const base = await seedMusicBase(request, sandbox!);
  const { get } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const current = async () => (await get(api + '/experience')).experience;
  const fills: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().includes('/fill') && !req.url().includes('dismiss'))
      fills.push(req.url());
  });
  await page.goto('/workspaces/' + base.slug + '?mode=details');
  await expect(control(page, 'spot-records')).toBeVisible({ timeout: 30000 });
  await expect(page.locator('.music-base-library')).toContainText('No folders linked yet');
  await control(page, 'spot-guitar').press('Enter');
  await expect(page.locator('.base-room-side')).toContainText('Ideas & references');
  await control(page, 'spot-records').click();
  await shot(page, '09-studio');
  await rememberScan(page, request, base.id);
  await press(page, 'Link folders');
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  if (await links.getByRole('button', { name: 'Start song list' }).isVisible())
    await press(page, 'Start song list');
  await links.getByRole('checkbox', { name: /^Music/ }).check();
  await press(page, 'Review 1 folder');
  await press(page, 'Link & list songs');
  await expect(page.locator('.music-base-library')).toContainText('12 songs listed', {
    timeout: 30000
  });
  await expect((await current()).details_on).toBeFalsy();
  await page.getByRole('button', { name: 'Read song details', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Not now', exact: true })).toBeVisible();
  await shot(page, '10-decline');
  await press(page, 'Not now');
  await expect(page.getByRole('button', { name: 'Read song details', exact: true })).toBeHidden();
  expect((await current()).details_on).toBeFalsy();
  await page.getByRole('button', { name: /^All 12 songs/ }).click();
  const library = page.locator('#projectLibraryDialog');
  await library.getByRole('button', { name: 'Add Music 01 to the shortlist', exact: true }).click();
  await expect(
    library.getByRole('button', { name: 'Remove Music 01 from the shortlist' })
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.music-base-shortlist')).toContainText('Shortlist (1)');
  await control(page, 'spot-record').click();
  await expect(page.locator('.base-room-side')).toContainText('Music 01');
  await shot(page, '11-shortlist');
  expect((await current()).library.active).toBeFalsy();
  expect(
    (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === base.id)
  ).toHaveLength(0);
  expect(fills).toEqual([]);
  expect(changedFiles(base.home)).toEqual([]);
});

test('studio activation, review and inactivation keep exactly one linked workspace', async ({
  page,
  request
}) => {
  const { id, slug } = await findBase(request);
  const { get } = client(request);
  const current = async () =>
    (await get('/api/workspaces/' + id + '/assistant-program/experience')).experience;
  const children = async () =>
    (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === id);
  const studio = async () => {
    await page.goto('/workspaces/' + slug + '?mode=details');
    await expect(control(page, 'spot-console')).toBeVisible({ timeout: 30000 });
  };
  const setActive = async (on: boolean) => {
    await control(page, 'spot-console').click();
    const panel = page.locator('.base-room-side');
    await panel
      .getByRole('button', { name: on ? /^Choose active songs/ : /^Change active songs/ })
      .click();
    const picker = page.locator('dialog.home-active-songs[open]');
    const input = picker.locator('[data-song] input[data-pick]' + (on ? '' : ':checked'));
    if (on) await picker.getByRole('checkbox', { name: 'Music 01', exact: true }).check();
    else {
      await expect(input).toHaveCount(1);
      await input.uncheck();
    }
    await expect(picker.locator('.active-songs-create input')).not.toBeChecked();
    await press(page, 'Review changes');
    await press(page, 'Save changes');
    await expect(picker).toBeHidden();
    await expect.poll(async () => (await current()).library.active || 0).toBe(on ? 1 : 0);
  };
  await studio();
  await setActive(true);
  expect(await children()).toEqual([]);
  await expect(page.locator('.music-console')).toContainText('Music 01');
  await shot(page, '12-active');
  await mode(page, 'map');
  const sites = page.locator('[data-base-landmark]');
  await expect(sites).toHaveText(['Song library', 'Ideas & links']);
  await expect(page.locator('.ws-cmd-base-count')).toHaveText(/0 workspaces/);
  await expect(page.locator('[data-cmd-setup-active]')).toBeVisible();
  await shot(page, '21-studio-empty');
  await sites.first().click();
  await expect(page.locator('.base-room-side .music-base-library')).toBeVisible();
  const choose = async () => {
    await control(page, 'spot-record').click();
    await page
      .locator('.music-base-shortlist')
      .getByRole('button', { name: 'Choose a project' })
      .click();
    const sheet = page.locator('dialog.music-project[open]');
    await press(page, 'Explore shortlist');
    await sheet
      .getByRole('button', { name: /^(Music 01|Night train)/ })
      .first()
      .click();
    return sheet;
  };
  const review = await choose();
  await review.getByLabel('Workspace name').fill('Night train');
  await expect(review.getByLabel(/Allow project folder/)).not.toBeChecked();
  await review.getByLabel(/Allow project folder/).check();
  await press(page, 'Review choices');
  await expect(review).toContainText('Music 01.rpp');
  await shot(page, '13-music-review');
  expect(await children()).toHaveLength(0);
  await press(page, 'Create workspace');
  const returnLink = page.getByRole('link', { name: 'Back to Base', exact: true });
  await expect(returnLink).toBeVisible();
  const created = await children();
  expect(created).toHaveLength(1);
  await back(page);
  await expect(control(page, 'spot-record')).toBeVisible();
  await choose();
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', created[0].id);
  await back(page);
  await setActive(false);
  await mode(page, 'map');
  await expect(page.locator('.ws-map-tile[data-ws-id="' + created[0].id + '"]')).toHaveCount(1);
  await expect(sites).toHaveCount(2);
  await shot(page, '14-inactive');
  await checkMapReturn(page, created[0].id, '22-studio-project');
  expect(await children()).toHaveLength(1);
  expect((await current()).details_on).toBeFalsy();
  expect(changedFiles(join(sandbox!, 'home'))).toEqual([]);
});

test('studio falls back to text and recovers from a disabled provider', async ({
  page,
  request
}) => {
  const { id, slug } = await findBase(request);
  const { post } = client(request);
  const api = '/api/workspaces/' + id + '/assistant-program/experience';
  await page.route('**' + api, async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.experience.studio_layout = false;
    data.experience.read_only = true;
    await route.fulfill({ response, json: data });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/workspaces/' + slug + '?mode=details');
  await expect(page.locator('.studio-welcome')).toContainText('read-only');
  await expect(room(page).locator('[data-room-control^="spot-"]')).toHaveCount(0);
  await expect(page.locator('.music-add')).toHaveCount(0);
  await control(page, 'link-records').press('Enter');
  await expect(page.locator('dialog.base-room-sheet[open]')).toContainText('12 songs listed');
  await shot(page, '15-studio-text');
  await page.keyboard.press('Escape');
  await expect(control(page, 'link-records')).toBeFocused();
  await page.unroute('**' + api);
  await post('/api/plugins/music-project-management/disable', {});
  try {
    await page.reload();
    await expect(page.getByText('its plugin is disabled')).toBeVisible({ timeout: 30000 });
    await expect(room(page)).toHaveCount(0);
    await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('Night train');
    await shot(page, '16-recovery');
  } finally {
    await post('/api/plugins/music-project-management/enable', {});
  }
  await page.reload();
  await expect(control(page, 'spot-records')).toBeVisible({ timeout: 30000 });
});
