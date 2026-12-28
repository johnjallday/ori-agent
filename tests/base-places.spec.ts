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
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';

// ORI_BASE_PLACES_SANDBOX must be a fresh split-profile wt demo. Run with
// -g @study, then restart the same profile and run -g @restartStudy.
// In a different demo with the reviewed packages enabled, use -g @studio
// and then -g @restartStudio. All screenshots stay in this checkout.
const sandbox = process.env.ORI_BASE_PLACES_SANDBOX;
test.skip(!sandbox, 'Needs an isolated split-profile demo');
baseManagerModels();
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
  await form.getByRole('button', { name: 'Choose manager' }).click();
  await confirmBaseManagers(page);
  await expect(page.locator('[data-cmd-view-mode="details"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(room(page)).toBeVisible();
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText(
    'No project workspaces yet'
  );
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

test(
  'a study keeps the first idea and returns keyboard focus from the small room',
  { tag: '@study' },
  async ({ page, request }) => {
    const { get, post } = client(request);
    await post('/api/onboarding/skip', {});
    const { default_workspace_root } = await get('/api/settings/workspace-root');
    await post('/api/settings/workspace-root', { workspace_root: default_workspace_root });
    const id = await newBase(page, 'Photography');
    expect(id).toBeTruthy();
    const roles = async () => (await get('/api/workspaces/' + id + '/roles')).roles;
    const assigned = (await roles()).entry_agent_name;
    expect(assigned).toBeTruthy();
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
    await expect(room(page).locator('.base-room-side')).toContainText('No project workspaces yet');
    await control(page, 'link-board').press('Enter');
    await save(page, 'Add idea', 'Morning reflections');
    await expect(page.locator('.music-base-collected li button')).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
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
    expect(await roles()).toMatchObject({ filled_count: 1, entry_agent_name: assigned });
  }
);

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

test(
  'focus, independent copies and explicit Travel survive lost replies',
  { tag: '@study' },
  async ({ page, request }) => {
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
  }
);

// This journey runs in a separate fresh demo with the reviewed Music and
// REAPER packages enabled, matching the Music Library First fixture.
test(
  'studio lists and stars a song without accepting detail reads',
  { tag: '@studio' },
  async ({ page, request }) => {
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
    const studio = page.locator('dialog.music-journey[open]');
    await room(page).getByRole('button', { name: 'Set up my studio' }).click();
    const first = await studio.locator('[aria-current=step]').innerText();
    await studio.getByRole('button', { name: 'Finish later' }).click();
    await page.reload();
    await room(page).getByRole('button', { name: 'Continue setup' }).click();
    await expect(studio.locator('[aria-current=step]')).toHaveText(first, { useInnerText: true });
    await shot(page, '30-resume');
    await studio.getByRole('button', { name: 'Finish later' }).click();
    await expect(studio).toHaveCount(0);
    await expect(room(page).getByRole('button', { name: 'Continue setup' })).toBeFocused();
    await page.getByRole('button', { name: 'Link folders', exact: true }).click();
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
    await library
      .getByRole('button', { name: 'Add Music 01 to the shortlist', exact: true })
      .click();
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
  }
);

test(
  'studio activation, review and inactivation keep exactly one linked workspace',
  { tag: '@studio' },
  async ({ page, request }) => {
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
  }
);

test(
  'studio falls back to text and recovers from a disabled provider',
  { tag: '@studio' },
  async ({ page, request }) => {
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
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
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
  }
);

// Restart the same sandbox with scripts/demo-server.sh before these readbacks.
test(
  'study restart restores private originals, appearance, focus and real projects',
  { tag: '@restartStudy' },
  async ({ page, request }) => {
    const { get } = client(request);
    const rows = (await get('/api/workspaces')).folders;
    for (const travel of [false, true]) {
      const base = rows.find((w: any) => w.name === (travel ? 'Travel' : 'Photography'));
      const projects = rows.filter((w: any) => w.parent_id === base.id);
      expect(projects).toHaveLength(1);
      const endpoint = '/api/workspaces/' + base.id + '/assistant-program/collected?room=1';
      const state = await get(endpoint);
      expect(state.items).toHaveLength(5);
      expect(
        state.items
          .filter((i: any) => i.pinned)
          .map((i: any) => i.title)
          .sort()
      ).toEqual(travel ? ['Cliff walk'] : ['Lens notes', 'Window light']);
      await page.goto('/workspaces/' + base.folder_slug + '?mode=details');
      await expect(control(page, 'appearance')).toHaveValue(travel ? 'travel' : 'study');
      await control(page, 'link-desk').press('Enter');
      await expect(page.locator('.base-room-side .base-focus li')).toHaveCount(travel ? 1 : 2);
      await mode(page, 'map');
      await expect(page.locator('.ws-map-tile')).toHaveCount(1);
      await expect(page.locator('[data-base-landmark]')).toHaveCount(2);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.reload();
      await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
      const sites = page.locator('[data-base-landmark]');
      await expect(sites.first()).toHaveText(travel ? 'Saved places' : 'Resources');
      await page.waitForFunction(
        () => (window as any).OriWorkspaceMap.getLayoutState().status === 'ready'
      );
      await expect.poll(async () => (await mapStatus(page)).zoom).toBeGreaterThan(0.5);
      await expect(async () => {
        await sites
          .first()
          .evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect(sites.first()).toBeInViewport({ ratio: 0.9, timeout: 500 });
        await expect(sites.last()).toBeInViewport({ ratio: 0.9, timeout: 500 });
      }).toPass({ timeout: 5000 });
      await shot(page, travel ? '24-travel-mobile' : '23-mobile');
      await sites.last().press('Enter');
      const sheet = page.locator('dialog.base-room-sheet[open]');
      await expect(sheet).toContainText('Sunrise times');
      await page.keyboard.press('Escape');
      await expect(control(page, 'link-board')).toBeFocused();
      await control(page, 'link-cabinet').click();
      await expect(sheet).toContainText(projects[0].name);
      await page.keyboard.press('Escape');
      await page.setViewportSize({ width: 1440, height: 960 });
      expect(await get(endpoint)).toEqual(state);
    }
  }
);

test(
  'studio restart keeps the shortlist and the inactive song building',
  { tag: '@restartStudio' },
  async ({ page, request }) => {
    const { get } = client(request);
    const { id, slug } = await findBase(request);
    const current = (await get('/api/workspaces/' + id + '/assistant-program/experience'))
      .experience;
    expect(current.library.active || 0).toBe(0);
    expect(current.details_on).toBeFalsy();
    await page.goto('/workspaces/' + slug + '?mode=map');
    await expect(page.locator('.ws-map-tile')).toHaveCount(1);
    await expect(page.locator('.ws-map-tile')).toContainText('Night train');
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('1 workspace · 12 songs listed');
    await shot(page, '25-studio-return');
    await page.locator('[data-base-landmark="records"]').press('Enter');
    await expect(page.locator('.base-room-side')).toContainText('12 songs listed');
    await control(page, 'link-record').press('Enter');
    await expect(page.locator('.base-room-side')).toContainText('Shortlist (1)');
    expect(changedFiles(join(sandbox!, 'home'))).toEqual([]);
  }
);

test(
  'failed reads leave existing collections and membership unknown until retry',
  { tag: '@restartStudy' },
  async ({ page }) => {
    const index = '**/assistant-program/collected?room=1';
    const tree = '**/api/workspaces?tree=true';
    await page.route(index, r => r.abort());
    await page.route(tree, r => r.abort());
    await page.goto('/workspaces/photography?mode=details');
    const cabinet = page.locator('.ws-cmd-linked-workspaces');
    await expect(cabinet).toContainText('Projects are unavailable');
    await expect(cabinet).not.toContainText('(0)');
    const panel = page.locator('.base-room-side');
    await control(page, 'link-shelf').click();
    await expect(panel).toContainText('could not be read');
    await expect(panel).not.toContainText('Resources (0)');
    await expect(page.locator('select[data-room-control]')).toHaveCount(0);
    await shot(page, '26-unavailable');
    await page.unroute(index);
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(panel).toContainText('Window light');
    await mode(page, 'map');
    await expect(page.locator('[data-base-landmark]')).toHaveCount(0);
    await expect(page.locator('.ws-cmd-base-count')).toHaveCount(0);
    await expect(page.getByText('Workspace map is loading or unavailable.')).toBeVisible();
    await page.unroute(tree);
    await page.reload();
    await expect(page.locator('[data-base-landmark]')).toHaveCount(2);
    await expect(page.locator('.ws-map-tile')).toHaveCount(1);
  }
);

test(
  'a staffed neighborhood has one real agent and every project remains reachable',
  { tag: '@restartStudy' },
  async ({ page, request }) => {
    const { get, post } = client(request);
    const name = 'Street photography';
    const lookup = async () =>
      (await get('/api/workspaces')).folders.find((w: any) => w.name === name);
    let base = await lookup();
    if (!base) {
      await newBase(page, name);
      base = await lookup();
    }
    const roles = async () => (await get('/api/workspaces/' + base.id + '/roles')).roles;
    if (!(await roles()).filled_count) {
      await page.goto('/workspaces/' + base.folder_slug + '?mode=details');
      await press(page, 'Hire a manager');
      const review = page.getByRole('dialog', { name: 'Hire a manager' });
      const confirm = review.getByRole('button', { name: 'Hire manager', exact: true });
      await expect(confirm).toBeVisible();
      if (await confirm.isDisabled())
        await review.locator('[data-agent-create-field="model"]').selectOption({ index: 1 });
      await confirm.click();
      await expect(review).toBeHidden();
    }
    const roster = await roles();
    expect(roster.filled_count).toBe(1);
    const manager = roster.roles.find((r: any) => r.role_id === 'group-manager').agent.name;
    const members = async () =>
      (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === base.id);
    const before = await members();
    for (let i = before.length; i < 24; i++) {
      await post('/api/workspaces', {
        name:
          'Field study ' +
          (i + 1) +
          (i === 23 ? ' · The last evening on a very long walk through the old town' : ''),
        parent_id: base.id,
        blank: true,
        create_template_agents: false
      });
    }
    const children = await members();
    expect(children).toHaveLength(24);
    await page.goto('/workspaces/' + base.folder_slug + '?mode=map');
    const sites = page.locator('[data-base-landmark]');
    const tiles = page.locator('.ws-map-tile[data-ws-id]');
    await expect(sites).toHaveCount(2);
    await expect(tiles).toHaveCount(24);
    await expect(page.locator('.ws-map-unit')).toHaveCount(1);
    await expect(page.locator('.ws-map-unit')).toContainText(manager);
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('24 workspaces');
    await expect.poll(async () => (await mapStatus(page)).zoom).toBeGreaterThan(0.3);
    await shot(page, '27-staffed');
    const ids = children.map((w: any) => w.id).sort();
    expect(
      await tiles.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-ws-id')).sort())
    ).toEqual(ids);
    await mode(page, 'details');
    await control(page, 'link-cabinet').press('Enter');
    const links = page.locator('.base-room-side [data-member-id]');
    await expect(links).toHaveCount(24);
    expect(
      await links.evaluateAll(nodes =>
        nodes.map(node => node.getAttribute('data-member-id')).sort()
      )
    ).toEqual(ids);
    await shot(page, '28-cabinet');
    await page.setViewportSize({ width: 390, height: 844 });
    await control(page, 'link-cabinet').press('Enter');
    const last = children.find((w: any) => w.name.startsWith('Field study 24'));
    const late = page.locator('dialog.base-room-sheet[open] [data-member-id="' + last.id + '"]');
    await late.scrollIntoViewIfNeeded();
    expect(
      await late.locator('.group-member-name').evaluate(el => el.scrollWidth <= el.clientWidth + 1)
    ).toBeTruthy();
    await shot(page, '29-cabinet-mobile');
    await late.press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-workspace-id', last.id);
    // This API-seeded child, unlike a reviewed solo project, offers its own agent.
    const offer = page.getByRole('dialog', { name: 'Create an agent for Manager' });
    await offer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(offer).toBeHidden();
    await back(page);
    await expect(room(page)).toBeVisible();
  }
);

test(
  'overlapping pin and appearance requests survive, board scope and cancel focus stay local',
  { tag: '@restartStudy' },
  async ({ page, request }) => {
    const id = await newBase(page, 'Field notes ' + Date.now());
    const summary = room(page).locator('.music-add > summary');
    await summary.press('Enter');
    await press(page, 'New project');
    const project = page.locator('dialog.music-project[open]');
    await project.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
    await expect(summary).toBeFocused();
    await save(page, 'Add idea', 'Blue hour');
    await control(page, 'link-shelf').click();
    for (const name of ['Trail', 'Museum']) await save(page, 'Save resource', name);
    let proceed!: () => void;
    const paused = new Promise<void>(resolve => {
      proceed = resolve;
    });
    let writes = 0;
    await page.route('**/assistant-program/collected/room', async route => {
      writes++;
      await paused;
      await route.continue();
    });
    try {
      for (const name of ['Trail', 'Museum'])
        await page.getByRole('button', { name: 'Pin to Current focus · ' + name }).click();
      await control(page, 'appearance').selectOption('travel');
      await expect.poll(() => writes).toBe(3);
    } finally {
      proceed();
    }
    const read = () =>
      client(request).get('/api/workspaces/' + id + '/assistant-program/collected?room=1');
    await expect
      .poll(async () => {
        const state = await read();
        return [state.appearance, state.items.filter((i: any) => i.pinned).length];
      })
      .toEqual(['travel', 2]);
    await page.reload();
    await expect(control(page, 'appearance')).toHaveValue('travel');
    await control(page, 'link-desk').click();
    await expect(page.locator('.base-focus li')).toHaveCount(2);
    await control(page, 'link-board').click();
    await page.locator('.base-room-side [data-home-press="collected"]').click();
    const dialog = page.locator('dialog.music-collected[open]');
    await expect(dialog).toContainText('Trip ideas & links (1)');
    await expect(dialog).toContainText('Blue hour');
    await expect(dialog).not.toContainText('Museum');
    await shot(page, '33-board');
  }
);

test(
  'a mobile draft keeps focus through redraw and a failed post-save read offers recovery',
  { tag: '@restartStudy' },
  async ({ page }) => {
    await newBase(page, 'Light journal ' + Date.now());
    await page.setViewportSize({ width: 390, height: 844 });
    await control(page, 'link-shelf').press('Enter');
    const sheet = page.locator('dialog.base-room-sheet[open]');
    await sheet.getByRole('button', { name: 'Save resource' }).press('Enter');
    const form = page.locator('dialog.music-collected[open]');
    const title = form.getByLabel('Title');
    await title.fill('Only once');
    const original = await sheet.elementHandle();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => original!.evaluate(el => el.isConnected)).toBe(false);
    await expect(title).toBeFocused();
    await expect(title).toHaveValue('Only once');
    await expect(sheet).toHaveCount(0);
    await shot(page, '34-draft');
    const query = '**/assistant-program/collected?room=1';
    await page.route(query, route => route.abort());
    await form.locator('[type=submit]').press('Enter');
    await expect(sheet).toContainText('could not be read');
    await expect(sheet).not.toContainText('is saved');
    await shot(page, '35-retry-read');
    await page.unroute(query);
    await sheet.getByRole('button', { name: 'Try again' }).click();
    await expect(sheet).toContainText('Only once');
    await expect(sheet.locator('li')).toHaveCount(1);
  }
);

test(
  'a page-level Bootstrap review can take focus from the mobile Music console',
  { tag: '@restartStudio' },
  async ({ page, request }) => {
    const { slug } = await findBase(request);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/workspaces/' + slug + '?mode=details');
    await control(page, 'link-console').press('Enter');
    const sheet = page.locator('dialog.base-room-sheet[open]');
    await expect(sheet).toBeVisible();
    // Use the page's Bootstrap implementation without initiating a plugin download.
    await page.evaluate(() => {
      const root = document.createElement('div');
      root.className = 'modal';
      root.id = 'review-test';
      root.tabIndex = -1;
      root.innerHTML = '<div class="modal-dialog"><button>Review plugin</button></div>';
      document.body.append(root);
      (window as any).bootstrap.Modal.getOrCreateInstance(root).show();
    });
    await expect(sheet).toHaveCount(0);
    const button = page.locator('#review-test button');
    await button.focus();
    await expect(button).toBeFocused();
  }
);
