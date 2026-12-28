import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';

import { basename, join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { client } from './helpers/music-shortlist-base';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';

// Run on a fresh ORI_DEMO_SPLIT_PROFILE=1 wt demo
// with -g '@empty|@grow|@pin|@guard' before restarting, then run
// -g '@restart|@matrix|@folders|@nested'. Never seed a personal server.
const sandbox = process.env.ORI_BUILDINGS_SANDBOX;
test.skip(!sandbox, 'Requires a disposable split-profile demo');
baseManagerModels();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 100000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-map-buildings/' + name + '.png',
    animations: 'disabled'
  });
const plot = (page: Page, id: string) =>
  page.locator('.ws-map-base-plot[data-group-id="' + id + '"]');
const home = async (page: Page) => {
  await page.goto('/?view=map');
  await page.waitForFunction(
    () => (window as any).OriWorkspaceMap?.getLayoutState().status === 'ready'
  );
};
async function createBase(page: Page, name: string) {
  await home(page);
  await page.locator('#cockpitAddBaseBtn').click();
  const dialog = page.locator('#addBaseDialog');
  await dialog.locator('[name="baseName"]').fill(name);
  await dialog.getByRole('button', { name: 'Choose manager' }).press('Enter');
  await confirmBaseManagers(page);
  await expect(page.locator('.base-room')).toBeVisible();
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}
test.beforeEach(async ({ page, request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  expect((await client(request).get('/api/settings/system-paths')).home_dir).toBe(
    join(root, 'home')
  );
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 960 });
  page.setDefaultTimeout(10000);
});
test(
  'empty Base buildings keep their actions after the first idea',
  { tag: '@empty' },
  async ({ page, request }) => {
    const { get, post } = client(request);
    await post('/api/onboarding/skip', {});
    const { default_workspace_root } = await get('/api/settings/workspace-root');
    await post('/api/settings/workspace-root', { workspace_root: default_workspace_root });
    const id = await createBase(page, 'Personal Knowledge');
    await page.locator('.base-room').getByRole('button', { name: 'Add idea', exact: true }).click();
    const sheet = page.locator('dialog.music-collected[open]');
    await sheet.getByLabel('Title').fill('Field notes');
    await sheet.locator('[type=submit]').press('Enter');
    await expect(sheet).toHaveCount(0);
    const lab = await createBase(page, 'Software Development');
    const custom = await createBase(
      page,
      'A long weekend walking by the sea and through the mountains'
    );
    await home(page);
    for (const [base, variant] of [
      [id, 'library'],
      [lab, 'lab'],
      [custom, 'house']
    ]) {
      const district = plot(page, base);
      await expect(
        district.locator('.ws-map-base-building [data-building-variant="' + variant + '"]')
      ).toBeVisible();
      await expect(district.locator('[data-group-menu]')).toBeVisible();
      await expect(district).toContainText('0 workspaces');
    }
    await expect(page.locator('.ws-map-base-building')).toHaveCount(3);
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(0);
    await shot(page, '01-empty');
    await plot(page, id).locator('[data-group-open]').press('Enter');
    await expect(page.locator('.interest-base')).toContainText('Field notes');
    expect((await get('/api/workspaces/' + id + '/notes')).notes).toHaveLength(1);
  }
);

const baseRow = async (request: APIRequestContext, name = 'Personal Knowledge') => {
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  return tree.find((row: any) => row.name === name);
};
const addProject = (request: APIRequestContext, base: string, name: string) =>
  client(request).post('/api/workspaces', {
    name,
    parent_id: base,
    blank: true,
    create_template_agents: false
  });
const fit = async (page: Page) => {
  await page.locator('[data-map-fit]:visible').first().click();
  await expect(page.locator('.ws-map-base-building').first()).toBeInViewport();
};
const preview = (page: Page) => page.locator('.ws-map-preview');
test(
  'from one workspace to ten, Home keeps two shortcuts and Move edits the complete map',
  { tag: '@grow' },
  async ({ page, request }) => {
    const { id } = await baseRow(request);
    for (let n = 1; n <= 10; n++) {
      await addProject(request, id, 'Journal ' + n);
      if (n > 4 && n < 10) continue;
      await home(page);
      await fit(page);
      const district = plot(page, id);
      await expect(district).toContainText(n + (n === 1 ? ' workspace' : ' workspaces'));
      await expect(district.locator('.ws-map-preview-lines path')).toHaveCount(n > 3 ? 2 : n);
      await expect(preview(page)).toHaveCount(n > 3 ? 2 : n);
      await expect(preview(page).filter({ hasText: 'Journal 1' })).toHaveCount(1);
      if (n > 3) {
        await expect(preview(page).filter({ hasText: 'Journal 2' })).toHaveCount(1);
        await expect(district.locator('[data-base-more]')).toContainText('+' + (n - 2) + ' more');
        await expect(preview(page).locator('.ws-map-home-pin')).toHaveCount(2);
      }
      await shot(page, '02-growth-' + n);
    }
    const collapse = plot(page, id).locator('[data-group-collapse]');
    const facade = plot(page, id).locator('[data-group-open]');
    const initial = await facade.boundingBox();
    await collapse.press('Enter');
    await expect(collapse).toHaveAttribute('aria-expanded', 'false');
    await expect(preview(page)).toHaveCount(0);
    await expect(plot(page, id).locator('[data-group-open]')).toBeVisible();
    await expect.poll(async () => (await facade.boundingBox())?.x).toBeCloseTo(initial!.x, 0);
    await expect.poll(async () => (await facade.boundingBox())?.y).toBeCloseTo(initial!.y, 0);
    await shot(page, '03-collapsed');
    await collapse.click();
    await expect(preview(page)).toHaveCount(2);
    const positions = () =>
      page.evaluate(() => (window as any).OriWorkspaceMap.getLayoutState().positions);
    const before = await positions();
    await page.locator('[data-map-arrange]').click();
    await page.locator('[data-map-drag]').click();
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(10);
    await expect(preview(page)).toHaveCount(0);
    await page.locator('[data-map-drag]').click();
    await expect(preview(page)).toHaveCount(2);
    expect(await positions()).toEqual(before);
    await plot(page, id).locator('[data-base-more]').press('Enter');
    await expect(page.locator('.ws-cmd-base-count')).toHaveText('10 workspaces');
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(10);
    await expect(page.locator('[data-base-landmark]')).toHaveCount(2);
    await shot(page, '04-full-map');
  }
);

const readMap = (page: Page) =>
  page.evaluate(() => {
    const map = (window as any).OriWorkspaceMap;
    return { ...map.getCamera(), selected: map.getSelectedId(), scope: map.getScopeGroupId() };
  });
const find = async (page: Page, name: string) => {
  await page.locator('[data-find-on-map]').click();
  const finder = page.getByRole('dialog', { name: 'Find', exact: true });
  await finder.getByRole('searchbox').fill(name);
  await finder.getByRole('button', { name: new RegExp('^' + name + '\\b') }).press('Enter');
  await expect(finder).toBeHidden();
};
const tile = (page: Page, id: string) => page.locator('.ws-map-tile[data-ws-id="' + id + '"]');
const position = async (request: APIRequestContext) =>
  (await client(request).get('/api/workspace-map/layout')).layout.positions;
const byName = (row: any, name: string) => row.children.find((child: any) => child.name === name);
const pinDialog = (page: Page) => page.locator('dialog.base-pin-review[open]');
const pinButton = (page: Page) => page.locator('[data-pin-home]');
const pairAfter = async (page: Page, request: APIRequestContext) => {
  const base = await baseRow(request);
  expect(base.children).toHaveLength(10);
  expect(base.home_pins.ids).toEqual(['Journal 1', 'Journal 9'].map(name => byName(base, name).id));
  await expect(preview(page)).toHaveCount(2);
  for (const id of base.home_pins.ids)
    await expect(tile(page, id).locator('.ws-map-home-pin')).toHaveCount(1);
  const notes = (await client(request).get('/api/workspaces/' + base.id + '/notes')).notes;
  expect(notes.map((note: any) => note.name)).toEqual(['Field notes']);
  return base;
};
// Record a witness from the server that actually listened on the demo port.
// A second Playwright process alone is not a server restart.
function listener(url: string) {
  const port = new URL(url).port;
  const pid = execFileSync('lsof', ['-nP', '-t', '-iTCP:' + port, '-sTCP:LISTEN'], {
    encoding: 'utf8'
  }).trim();
  expect(pid).toMatch(/^\d+$/);
  return pid;
}
const witnessPath = () =>
  join('.tmp', 'before-restart-' + basename(realpathSync(sandbox!)) + '.json');

function contentsAndGrants(base: any) {
  const root = join(realpathSync(sandbox!), 'home', 'Ori Workspaces', base.folder_slug);
  const check = (dir: string, row: any) => {
    const { id } = row;
    const meta = JSON.parse(readFileSync(join(dir, 'workspace.json'), 'utf8'));
    expect(meta.id).toBe(id);
    // The session adapter normalizes a blank disk owner to local. Startup
    // materializes that same identity on disk for blank workspaces.
    expect(meta.owner_user_id || 'local').toBe(row.owner_user_id);
    return {
      id,
      folderMode: statSync(dir).mode,
      // Ori regenerates BACKLOG.md with a new sync time during startup.
      // Compare the user's data separately from generated runtime records.
      files: readdirSync(join(dir, 'files'))
        .filter(file => file !== 'BACKLOG.md')
        .sort(),
      note:
        id === byName(base, 'Journal 9').id
          ? readFileSync(join(dir, 'files', 'observations.txt'), 'utf8')
          : null,
      backlog:
        dir === root ? null : readFileSync(join(dir, 'BACKLOG.md'), 'utf8').split('\n# Backlog')[1],
      access: [
        row.owner_user_id,
        meta.allow_native_mcp_cli,
        meta.mcp_bindings,
        meta.agent_mcp_access,
        meta.skill_bindings,
        meta.agent_skill_access,
        meta.directory_references
      ]
    };
  };
  const snapshot = [
    check(root, base),
    ...base.children
      .map((row: any) => check(join(root, 'sub-workspaces', row.folder_slug), row))
      .sort((a: any, b: any) => a.id.localeCompare(b.id))
  ];
  return JSON.parse(JSON.stringify(snapshot));
}
test(
  'Find an unpinned project, cancel and replace only the second pin, and return to both maps',
  { tag: '@pin' },
  async ({ page, request, baseURL }) => {
    const base = await baseRow(request);
    const target = byName(base, 'Journal 9');
    const saved = { x: 576, y: 348 };
    const response = await request.patch('/api/workspace-map/layout', {
      data: { operations: [{ op: 'set_positions', positions: { [target.id]: saved } }] }
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    const before = await position(request);
    expect(before[target.id]).toEqual(saved);
    const projects = () =>
      baseRow(request).then(row =>
        row.children.map((c: any) => [
          c.id,
          c.parent_id,
          c.folder_slug,
          c.owner_user_id,
          c.directory_references,
          c.agent_count
        ])
      );
    const original = await projects();
    const folder = join(
      realpathSync(sandbox!),
      'home',
      'Ori Workspaces',
      'personal-knowledge',
      'sub-workspaces',
      'journal-9',
      'files'
    );
    expect(realpathSync(folder)).toBe(folder);
    writeFileSync(join(folder, 'observations.txt'), 'Rain, then sunshine.\n', {
      flag: 'wx',
      mode: 0o600
    });
    const files = contentsAndGrants(base);
    const other = await page.context().newPage();
    await installLocalCdn(other);
    await home(other);
    await expect(tile(other, byName(base, 'Journal 2').id)).toBeVisible();
    await page.bringToFront();
    await home(page);
    await fit(page);
    await page.locator('[data-map-zoom-in]').first().click();
    const homeView = await readMap(page);
    await plot(page, base.id).locator('[data-base-more]').press('Enter');
    await expect(page.locator('.ws-map-home-pin')).toHaveCount(2);
    await find(page, 'Journal 9');
    await expect(tile(page, target.id)).toBeFocused();
    await expect(tile(page, target.id)).toHaveAttribute('aria-pressed', 'true');
    await expect(pinButton(page)).toBeEnabled();
    await shot(page, '05-found');
    const local = await readMap(page);
    await pinButton(page).press('Enter');
    const dialog = pinDialog(page);
    await expect(dialog).toContainText('Replace Journal 1');
    await expect(dialog).toContainText('Replace Journal 2');
    await shot(page, '06-replacement');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(pinButton(page)).toBeFocused();
    expect((await baseRow(request)).home_pins).toEqual(base.home_pins);
    await pinButton(page).click();
    await dialog.getByRole('button', { name: 'Replace Journal 2', exact: true }).press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(pinButton(page)).toHaveText('Pinned to Home');
    await expect(tile(page, target.id).locator('.ws-map-home-pin')).toHaveCount(1);
    await expect(tile(page, target.id)).toHaveAccessibleName(/pinned to Home/);
    await expect.poll(() => readMap(page)).toEqual(local);
    await shot(page, '07-pinned');
    expect(contentsAndGrants(await baseRow(request))).toEqual(files);
    await other.bringToFront();
    // Headless windows can stay visible simultaneously.
    await other.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(tile(other, target.id).locator('.ws-map-home-pin')).toHaveCount(1);
    await expect(tile(other, byName(base, 'Journal 2').id)).toHaveCount(0);
    await other.close();
    await page.bringToFront();
    await tile(page, target.id).press('Enter');
    const back = page.getByRole('link', { name: 'Back to Base', exact: true });
    await expect(back).toHaveAttribute('href', '/workspaces/' + base.folder_slug + '?mode=map');
    // A blank API-created workspace lands on its existing manager offer.
    const offer = page.getByRole('dialog', { name: 'Create an agent for Manager' });
    await offer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(offer).toBeHidden();
    await back.press('Enter');
    await expect(tile(page, target.id)).toBeVisible();
    await expect.poll(() => readMap(page)).toEqual(local);
    await page.locator('[data-cmd-nav-home]').click();
    await pairAfter(page, request);
    await expect.poll(() => readMap(page)).toEqual(homeView);
    expect(await position(request)).toEqual(before);
    expect(await projects()).toEqual(original);
    await shot(page, '08-home-after');
    mkdirSync('.tmp', { recursive: true });
    writeFileSync(
      witnessPath(),
      JSON.stringify({
        pid: listener(baseURL!),
        base: base.id,
        files: contentsAndGrants(await baseRow(request))
      }),
      { flag: 'wx', mode: 0o600 }
    );
  }
);
test(
  'the same shortcuts and saved coordinates survive a server restart',
  { tag: '@restart' },
  async ({ page, request, baseURL }) => {
    const previous = JSON.parse(readFileSync(witnessPath(), 'utf8'));
    expect(listener(baseURL!), 'restart the same demo profile before this phase').not.toBe(
      previous.pid
    );
    await home(page);
    const base = await pairAfter(page, request);
    expect(base.id).toBe(previous.base);
    expect(contentsAndGrants(base)).toEqual(previous.files);
    expect((await position(request))[byName(base, 'Journal 9').id]).toEqual({ x: 576, y: 348 });
    await fit(page);
    await shot(page, '09-restarted');
    await plot(page, base.id).locator('[data-base-more]').click();
    await expect(page.locator('.ws-map-tile[data-ws-id]')).toHaveCount(10);
    await expect(page.locator('[data-base-landmark]')).toHaveCount(2);
    await find(page, 'Journal 2');
    await expect(tile(page, byName(base, 'Journal 2').id)).toBeFocused();
  }
);

test(
  'stale, failed or read-only saves leave the last choice alone',
  { tag: '@guard' },
  async ({ page, request }) => {
    const base = await baseRow(request);
    const url = '/workspaces/' + base.folder_slug + '?mode=map';
    await page.goto(url);
    await find(page, 'Journal 3');
    const endpoint = '**/api/workspaces/' + base.id + '/home-pins';
    for (const status of [409, 500]) {
      await page.route(endpoint, route => route.fulfill({ status, json: { error: 'Refused' } }), {
        times: 1
      });
      await pinButton(page).click();
      await pinDialog(page).getByRole('button', { name: 'Replace Journal 1' }).click();
      await expect(pinDialog(page).getByRole('alert')).toContainText(
        status === 409 ? 'changed' : 'Could not confirm'
      );
      await shot(page, '10-refused-' + status);
      await pinDialog(page).getByRole('button', { name: 'Close' }).click();
      expect((await baseRow(request)).home_pins).toEqual(base.home_pins);
    }
    await page.route(endpoint, () => {}, { times: 1 });
    await pinButton(page).click();
    await pinDialog(page).getByRole('button', { name: 'Replace Journal 1' }).click();
    await expect(pinDialog(page).getByRole('alert')).toContainText('Could not confirm', {
      timeout: 15000
    });
    await page.keyboard.press('Escape');
    await expect(pinDialog(page)).toHaveCount(0);
    expect((await baseRow(request)).home_pins).toEqual(base.home_pins);
    await page.route('**/api/workspace-map/layout', route =>
      route.fulfill({ status: 503, json: {} })
    );
    await page.reload();
    await expect(page.locator('.ws-map-notice')).toContainText('Positions cannot be saved');
    await tile(page, byName(base, 'Journal 3').id).click();
    await expect(pinButton(page)).toBeDisabled();
    await shot(page, '11-read-only');
    await page.unroute('**/api/workspace-map/layout');
    const data = await client(request).get('/api/workspaces?tree=true');
    for (const rows of [data.folders, data.workspaces]) {
      const row = rows.find((r: any) => r.id === base.id);
      delete row.home_pins;
      row.home_pins_unavailable = true;
    }
    await page.route('**/api/workspaces?tree=true', route => route.fulfill({ json: data }));
    await home(page);
    await expect(plot(page, base.id)).toContainText('Pins unavailable');
    await expect(preview(page).locator('.ws-map-home-pin')).toHaveCount(0);
    await plot(page, base.id).locator('[data-base-more]').press('Enter');
    await expect(page.getByText(/Home pins unavailable/)).toBeVisible();
    await expect(pinButton(page)).toHaveCount(0);
    await page.unroute('**/api/workspaces?tree=true');
    await page.route('**/api/workspaces?tree=true', route =>
      route.fulfill({ status: 503, json: {} })
    );
    await page.reload();
    await expect(page.locator('[data-cmd-member-retry]').first()).toBeVisible();
    await expect(pinButton(page)).toHaveCount(0);
    await expect(page.locator('.ws-cmd-base-count')).toHaveCount(0);
    await shot(page, '12-members-unavailable');
    expect((await baseRow(request)).home_pins).toEqual(base.home_pins);
  }
);

const theme = (page: Page, name: string) =>
  page.evaluate(value => document.documentElement.setAttribute('data-bs-theme', value), name);
test.describe('touch controls', () => {
  test.use({ hasTouch: true });
  test(
    'independent Bases, matching group, custom frame and the hidden project link',
    { tag: '@matrix' },
    async ({ page, request }) => {
      const { get, post } = client(request);
      const knowledge = await baseRow(request);
      const lab = await baseRow(request, 'Software Development');
      const trip = (await get('/api/workspaces?tree=true')).folders.find((r: any) =>
        r.name.startsWith('A long weekend')
      );
      for (const [base, names] of [
        [lab, ['Bridge', 'Guide', 'Seasons', 'Tracks']],
        [trip, ['Walking plan for the entire coastline and the islands', 'Photos']]
      ] as const) {
        for (const name of names)
          if (!byName({ ...base, children: base.children || [] }, name))
            await addProject(request, base.id, name);
      }
      const group =
        (await baseRow(request, 'Music Production')) ||
        (
          await post('/api/workspaces', {
            name: 'Music Production',
            kind: 'group',
            unstaffed_group: true
          })
        ).folder;
      const frame = { x: 688, y: 140, width: 1512, height: 1160 };
      const res = await request.patch('/api/workspace-map/layout', {
        data: { operations: [{ op: 'set_group_frame', group_id: lab.id, frame }] }
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      const layout = async () => (await get('/api/workspace-map/layout')).layout;
      const original = await layout();
      expect(original.groups[lab.id].frame).toEqual(frame);
      await home(page);
      await fit(page);
      await expect(preview(page)).toHaveCount(6);
      await expect(plot(page, knowledge.id).locator('[data-base-more]')).toContainText('+8 more');
      const more = plot(page, lab.id).locator('[data-base-more]');
      await expect(more).toContainText('+2 more');
      await expect(plot(page, group.id)).toHaveCount(0);
      await expect(
        page.locator('.ws-map-district[data-group-id="' + group.id + '"]')
      ).toContainText('Music Production');
      await theme(page, 'dark');
      await shot(page, '13-multiple-dark');
      await page.setViewportSize({ width: 390, height: 844 });
      await fit(page);
      await shot(page, '14-mobile-dark');
      await theme(page, 'light');
      await shot(page, '15-mobile-light');
      // Centre the Base via Show on map, then zoom in using the touch dock.
      await page.goto('/?view=map&show_on_map=' + lab.id);
      await expect.poll(async () => (await readMap(page)).selected).toBe(lab.id);
      for (let i = 0; i < 12 && (await readMap(page)).zoom < 0.96; i++) {
        await page.locator('[data-map-zoom-in]:visible').first().tap();
      }
      await expect(more).toBeInViewport();
      expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(43);
      await theme(page, 'light');
      await shot(page, '15-mobile-zoom');
      await more.tap();
      await expect(page.locator('.ws-cmd-base-count')).toHaveText('4 workspaces');
      const dev = await baseRow(request, lab.name);
      const target = byName(dev, 'Tracks');
      await find(page, target.name);
      await expect(tile(page, target.id)).toBeInViewport();
      const selectedView = await readMap(page);
      await pinButton(page).tap();
      const dialog = pinDialog(page);
      await expect(dialog).toBeVisible();
      await shot(page, '16-mobile-review');
      await dialog.getByRole('button', { name: 'Cancel' }).tap();
      await expect(dialog).toHaveCount(0);
      expect((await baseRow(request, lab.name)).home_pins).toEqual(dev.home_pins);
      await pinButton(page).tap();
      await dialog.getByRole('button', { name: 'Replace Bridge', exact: true }).tap();
      await expect(pinButton(page)).toHaveText('Pinned to Home');
      expect((await baseRow(request, lab.name)).home_pins.ids).toEqual([
        target.id,
        byName(dev, 'Guide').id
      ]);
      expect((await baseRow(request)).home_pins).toEqual(knowledge.home_pins);
      await page.locator('[data-hide-member-folders]').tap();
      await expect(tile(page, target.id).locator('.ws-map-home-pin')).toBeInViewport();
      expect(await readMap(page)).toEqual(selectedView);
      await shot(page, '17-mobile-pinned');
      const hidden = byName(knowledge, 'Journal 5');
      await page.goto('/?view=map&show_on_map=' + hidden.id);
      await expect(tile(page, hidden.id)).toHaveAttribute('aria-pressed', 'true');
      expect((await readMap(page)).scope).toBe(knowledge.id);
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto('/?view=map&move=' + hidden.id);
      const viewport = page.locator('[data-ws-map-viewport]');
      await expect(viewport).toBeFocused();
      await expect(tile(page, hidden.id)).toBeVisible();
      await viewport.press('ArrowRight');
      await viewport.press('Escape');
      await home(page);
      await expect(tile(page, target.id).locator('.ws-map-home-pin')).toHaveCount(1);
      const after = await layout();
      expect(after.groups).toEqual(original.groups);
      expect(after.positions).toEqual(original.positions);
      expect((await baseRow(request)).home_pins).toEqual(knowledge.home_pins);
    }
  );
});

test(
  'everyday folders retain their artwork alongside multiple Bases',
  { tag: '@folders' },
  async ({ page, request, baseURL }) => {
    const { get } = client(request);
    await freshGuidedHQ(request);
    const hq = (await get('/api/personal-hq/status')).status.workspace.id;
    const keys = ['desktop', 'documents', 'downloads'];
    for (const folder of ['Desktop', 'Documents', 'Downloads'])
      mkdirSync(join(sandbox!, 'home', folder));
    const quick = async (data: object) => {
      const res = await request.post('/api/personal-assistant/everyday-folders', {
        data,
        headers: { Origin: baseURL! }
      });
      expect(res.ok(), await res.text()).toBeTruthy();
      return res.json();
    };
    const rows = (await quick({ hq, action: 'review' })).folders.filter((row: any) =>
      keys.includes(row.key)
    );
    expect(rows).toHaveLength(3);
    await quick({
      hq,
      action: 'setup',
      selected: Object.fromEntries(rows.map((row: any) => [row.key, row.review]))
    });
    const folders = (await get('/api/workspaces?tree=true')).folders;
    await home(page);
    await fit(page);
    for (const key of keys) {
      const row = folders.find((item: any) => item.everyday_folder === key);
      expect(row, key).toBeTruthy();
      await expect(
        tile(page, row.id).locator('[data-building-variant="' + key + '"]')
      ).toBeVisible();
    }
    await expect(page.locator('.ws-map-base-building')).toHaveCount(3);
    await shot(page, '18-folders');
  }
);

test(
  'hidden arrivals, a folded Move link and an ordinary group with a verified Base',
  { tag: '@nested' },
  async ({ page, request }) => {
    const base = await baseRow(request);
    const hidden = byName(base, 'Journal 7');
    await home(page);
    const district = plot(page, base.id);
    await expect(district.locator('[data-base-more]')).toBeVisible();
    const count = await page.evaluate(
      ([id, group]) => (window as any).OriWorkspaceMap.framePlaced([id], group),
      [hidden.id, base.id]
    );
    expect(count).toBe(1);
    await expect(district.locator('[data-base-more]')).toBeInViewport();
    await district.locator('[data-group-collapse]').press('Enter');
    await expect(district.locator('[data-group-collapse]')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    const before = await position(request);
    await page.goto('/?view=map&move=' + hidden.id);
    await expect(tile(page, hidden.id)).toBeInViewport();
    const viewport = page.locator('[data-ws-map-viewport]');
    await viewport.press('ArrowDown');
    await viewport.press('Escape');
    await home(page);
    await expect(district.locator('[data-group-collapse]')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(await position(request)).toEqual(before);
    const parent = await baseRow(request, 'Music Production');
    const lab = await baseRow(request, 'Software Development');
    const moved = await request.patch('/api/workspaces/' + lab.id, {
      data: { parent_id: parent.id }
    });
    expect(moved.ok(), await moved.text()).toBeTruthy();
    await home(page);
    await fit(page);
    await expect(plot(page, lab.id).locator('[data-group-open]')).toBeVisible();
    await shot(page, '19-nested');
    await expect(
      page.locator('.ws-map-district[data-group-id="' + parent.id + '"] .ws-map-district-conflict')
    ).toHaveCount(0);
    await plot(page, lab.id).locator('[data-base-more]').press('Enter');
    await expect(page.locator('.ws-map-home-pin')).toHaveCount(2);
    await find(page, 'Bridge');
    await expect(pinButton(page)).toBeEnabled();
  }
);
