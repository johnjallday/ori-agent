import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { baseManagerModels, confirmBaseManagers } from './helpers/base-managers';
import { installLocalCdn } from './helpers/offline-cdn';
import { stageReviewedFolderPackages } from './helpers/reviewed-folder-packages';
import {
  client,
  seedMusicBase,
  findBase,
  rememberScan,
  changedFiles,
  FOLDERS
} from './helpers/music-shortlist-base';

// Run on a fresh split-profile wt demo. All fixtures and packages belong to
// that disposable server. Nothing on the host Desktop or Music folder is used.
const sandbox = process.env.ORI_BASE_NAV_SANDBOX;
test.skip(!sandbox, 'Requires a fresh split-profile demo');
baseManagerModels();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 240000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-base-navigation/' + name + '.png',
    animations: 'disabled'
  });
const places = (page: Page) => page.getByRole('navigation', { name: 'Places' });
const destination = (page: Page, id: string) =>
  places(page).locator('[data-destination="' + id + '"]');
const menu = (page: Page) => page.getByRole('button', { name: 'Places', exact: true });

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
  await page.setViewportSize({ width: 1440, height: 950 });
  page.setDefaultTimeout(15000);
});

test('stage reviewed packages and a fresh Music Base', async ({ request }) => {
  const { get } = client(request);
  expect((await get('/api/workspaces')).folders).toHaveLength(0);
  await stageReviewedFolderPackages(request);
  const base = await seedMusicBase(request, sandbox!);
  mkdirSync(join(base.home, 'Desktop'), { recursive: true });
});

test('list 48 songs with no projects and link Desktop', async ({ page, request, baseURL }) => {
  const { get, post } = client(request);
  const base = await findBase(request);
  const hq = (await get('/api/personal-hq/status')).status.workspace.id;
  const folders = '/api/personal-assistant/everyday-folders';
  const quick = async (data: object) => {
    const res = await request.post(folders, { data, headers: { Origin: baseURL! } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const desktop = (await quick({ hq, action: 'review' })).folders.find(
    (row: any) => row.key === 'desktop'
  );
  await quick({ hq, action: 'setup', selected: { desktop: desktop.review } });
  await page.goto('/workspaces/' + base.slug + '?mode=details');
  await expect(page.locator('.music-base-library')).toContainText('No folders linked yet', {
    timeout: 30000
  });
  await rememberScan(page, request, base.id);
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Link folders\s*List/ }).click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  const start = links.getByRole('button', { name: 'Start song list' });
  if (await start.isVisible()) await start.click();
  for (const folder of FOLDERS)
    await links.getByRole('checkbox', { name: new RegExp('^' + folder) }).check();
  await links.getByRole('button', { name: 'Review 4 folders' }).click();
  await links.getByRole('button', { name: 'Link & list songs' }).click();
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed', {
    timeout: 30000
  });
  const api = '/api/workspaces/' + base.id + '/assistant-program/library/projects';
  const song = (await get(api + '?view=current&folder_sections=1&sort=name')).rows[0];
  await post(api + '/' + song.id + '/star', { starred: true });
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText('No workspaces yet');
  await shot(page, '01-library');
});

test('direct solo creation', async ({ page }) => {
  await page.goto('/?view=map');
  await page.locator('#cockpitNewWorkspaceBtn').click();
  const create = page.locator('#nameWorkspaceModal');
  await create.getByRole('textbox', { name: 'Name' }).fill('Sketchbook');
  await create.getByRole('button', { name: 'Create solo', exact: true }).click();
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Sketchbook');
  await expect(places(page)).toBeVisible();
});

test('open an empty general Base with a manager', async ({ page }) => {
  await page.goto('/workspaces/sketchbook');
  await destination(page, '').click();
  await expect(destination(page, '')).toHaveAttribute('aria-current', 'page');
  await page.locator('#cockpitAddBaseBtn').click();
  const form = page.locator('#addBaseDialog');
  await form.getByRole('button', { name: 'Travel' }).click();
  await form.getByRole('button', { name: 'Choose manager' }).click();
  await confirmBaseManagers(page);
  await expect(page.locator('.interest-base')).toContainText('Ideas & references (0)');
  await expect(page.locator('.ws-cmd-linked-workspaces')).toContainText(
    'No project workspaces yet'
  );
});

test('Places on Home and workspace pages, keyboard and narrow menu', async ({ page, request }) => {
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  const travel = tree.find((row: any) => row.navigation_kind === 'base');
  const music = tree.find((row: any) => row.navigation_kind === 'music');
  const desktop = tree.find((row: any) => row.navigation_kind === 'desktop');
  const solo = tree.find((row: any) => row.name === 'Sketchbook');
  expect([travel, music, desktop, solo].filter(Boolean)).toHaveLength(4);
  await page.goto('/?view=tree');
  await expect(page.locator('[data-tree-row="' + travel.id + '"]')).toBeVisible();
  await expect(destination(page, '')).toHaveAttribute('aria-current', 'page');
  await shot(page, '02-home-files');
  await destination(page, travel.id).press('Enter');
  await expect(destination(page, travel.id)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.interest-base')).toBeVisible();
  await shot(page, '03-empty-base');
  await destination(page, music.id).press('Enter');
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
  await destination(page, desktop.id).click();
  await expect(destination(page, desktop.id)).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 390, height: 844 });
  await menu(page).press('Enter');
  await expect(destination(page, desktop.id)).toBeFocused();
  await shot(page, '04-mobile');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeFocused();
  await menu(page).click();
  await destination(page, solo.id).click();
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Sketchbook');
});

const district = (page: Page, id: string) =>
  page.locator('.ws-map-district[data-group-id="' + id + '"]');
const tile = (page: Page, id: string) => page.locator('.ws-map-tile[data-ws-id="' + id + '"]');
const command = (page: Page, mode: string) => page.locator('[data-cmd-view-mode="' + mode + '"]');
const mapCount = (page: Page) => page.locator('.ws-cmd-base-count');

test('both empty districts open and distinguish workspaces from the song list', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  const travel = tree.find((row: any) => row.navigation_kind === 'base');
  await page.goto('/?view=map');
  await expect(district(page, base.id)).toContainText('48 songs listed');
  for (const id of [travel.id, base.id]) {
    await expect(district(page, id)).toContainText('0 workspaces');
    await expect(district(page, id).locator('[data-group-open]')).toHaveCount(1);
  }
  await shot(page, '05-empty-districts');
  await district(page, travel.id).locator('[data-group-open]').click();
  await command(page, 'map').click();
  await expect(mapCount(page)).toHaveText('0 workspaces');
  await shot(page, '06-travel-map');
  await destination(page, '').click();
  await expect(district(page, base.id)).toContainText('48 songs listed');
  await district(page, base.id).locator('[data-group-open]').click();
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
  await command(page, 'map').click();
  await expect(mapCount(page)).toHaveText('0 workspaces · 48 songs listed');
  await shot(page, '07-empty-music');
});

test('cancel a review, then confirm just one project without a manager', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const { get } = client(request);
  const children = async () =>
    (await get('/api/workspaces')).folders.filter((row: any) => row.parent_id === base.id);
  await page.goto('/workspaces/' + base.slug + '?mode=details');
  const sheet = page.locator('dialog.music-project[open]');
  const press = (name: string) => sheet.getByRole('button', { name, exact: true }).click();
  const review = async () => {
    await page
      .locator('.music-base-shortlist')
      .getByRole('button', { name: 'Choose a project' })
      .click();
    await press('Explore shortlist');
    await expect(sheet).toContainText('You can choose a song yourself');
    await sheet
      .getByRole('button', { name: /^(Music|Studio|Sketches|Archive) 01/ })
      .first()
      .click();
    await sheet.getByLabel('Workspace name').fill('Night bus demo');
    await sheet.getByLabel(/Goal/).fill('Finish the bridge');
    await sheet.getByLabel(/Allow project folder/).check();
    await press('Review choices');
    await expect(sheet.getByRole('button', { name: 'Create workspace' })).toBeVisible();
  };
  await review();
  await shot(page, '08-review');
  await press('Cancel');
  await expect(sheet).toHaveCount(0);
  expect(await children()).toHaveLength(0);
  await review();
  const result = page.waitForResponse(res =>
    res.url().endsWith('/assistant-program/project/confirm')
  );
  await press('Create workspace');
  const response = await result;
  expect(response.ok()).toBeTruthy();
  const created = await children();
  expect(created).toHaveLength(1);
  const workspace_id = created[0].id;
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', workspace_id);
  expect((await children()).map((w: any) => w.id)).toEqual([workspace_id]);
});

test('open one saved project from each map, the sidebar and Overview', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const current = (await client(request).get('/api/workspaces?tree=true')).folders.find(
    (row: any) => row.id === base.id
  );
  expect(current.children).toHaveLength(1);
  const project = current.children[0].id;
  const check = async () => {
    await expect(destination(page, project)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.ws-cmd-title h2')).toHaveText('Night bus demo');
  };
  await page.goto('/?view=map');
  await page.reload();
  await expect(district(page, base.id)).toContainText('48 songs listed');
  await expect(district(page, base.id)).toContainText('1 workspace');
  await expect(destination(page, project)).toHaveCount(1);
  await expect(tile(page, project)).toHaveCount(1);
  await shot(page, '09-home-project');
  await tile(page, project).press('Enter');
  await check();
  await destination(page, '').click();
  await destination(page, project).click();
  await check();
  await destination(page, base.id).click();
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
  await page.locator('[data-member-id="' + project + '"]').click();
  await check();
  await destination(page, '').click();
  await district(page, base.id).locator('[data-group-open]').click();
  await command(page, 'map').click();
  await expect(mapCount(page)).toHaveText('1 workspace · 48 songs listed');
  await expect(tile(page, project)).toHaveCount(1);
  await shot(page, '10-base-project');
  await tile(page, project).press('Enter');
  await check();
});

const readMap = (page: Page) =>
  page.evaluate(() => {
    const map = (window as any).OriWorkspaceMap;
    return { ...map.getCamera(), selected: map.getSelectedId(), scope: map.getScopeGroupId() };
  });
async function moveCamera(page: Page, distance: number) {
  const canvas = page.locator('.ws-map-canvas');
  await canvas.scrollIntoViewIfNeeded();
  await page.waitForFunction(
    () => (window as any).OriWorkspaceMap?.getLayoutState().status === 'ready'
  );
  const start = await readMap(page);
  await page.locator('[data-map-zoom-in]').click();
  await expect.poll(async () => (await readMap(page)).zoom).toBeGreaterThan(start.zoom);
  await canvas.scrollIntoViewIfNeeded();
  const point = await canvas.evaluate(el => {
    const box = el.getBoundingClientRect();
    for (let x = box.left + 80; x < box.right - 80; x += 32) {
      for (let y = box.top + 40; y < box.bottom - 40; y += 32) {
        if (document.elementFromPoint(x, y)?.matches('.ws-map-world,.ws-map-canvas'))
          return { x, y };
      }
    }
    throw Error('No visible empty ground');
  });
  const zoomed = await readMap(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + distance, point.y + 14, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await readMap(page)).centerX).not.toEqual(zoomed.centerX);
}

const backLink = (page: Page) => page.getByRole('link', { name: 'Back to Base', exact: true });
const crumb = (page: Page) => page.locator('[data-cmd-parent-group]');
test('Back to Base keeps distinct panned and zoomed cameras, selection and browser history', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  const project = tree.find((row: any) => row.id === base.id).children[0];
  await page.goto('/?view=map');
  await expect(district(page, base.id)).toContainText('48 songs listed');
  await moveCamera(page, 44);
  const home = await readMap(page);
  await district(page, base.id).locator('[data-group-open]').click();
  await command(page, 'map').click();
  await expect(tile(page, project.id)).toBeVisible();
  await moveCamera(page, -58);
  await tile(page, project.id).click();
  await expect.poll(async () => (await readMap(page)).selected).toBe(project.id);
  const music = await readMap(page);
  expect(music.centerX).not.toBe(home.centerX);
  await shot(page, '11-music-position');
  await tile(page, project.id).press('Enter');
  await expect(crumb(page)).toHaveText('Shortlist Base');
  await expect(page.locator('[data-base-path] [aria-current]')).toHaveText(project.name);
  await expect(backLink(page)).toHaveAttribute('href', '/workspaces/' + base.slug + '?mode=map');
  await shot(page, '12-project');
  await page.goBack();
  await expect(tile(page, project.id)).toBeVisible();
  await expect.poll(() => readMap(page)).toEqual(music);
  await page.goForward();
  await expect(backLink(page)).toHaveAttribute('href', '/workspaces/' + base.slug + '?mode=map');
  await page.reload();
  await expect(destination(page, project.id)).toHaveAttribute('aria-current', 'page');
  await backLink(page).press('Enter');
  const verify = async () => {
    await expect(command(page, 'map')).toHaveAttribute('aria-pressed', 'true');
    await expect(tile(page, project.id)).toBeVisible();
    await expect(mapCount(page)).toHaveText('1 workspace · 48 songs listed');
    await expect.poll(() => readMap(page)).toEqual(music);
  };
  await verify();
  await shot(page, '13-return');
  await page.goBack();
  await expect(backLink(page)).toHaveAttribute('href', '/workspaces/' + base.slug + '?mode=map');
  await page.goForward();
  await verify();
  await page.reload();
  await verify();
  await page.locator('[data-cmd-nav-home]').click();
  await expect(tile(page, project.id)).toBeVisible();
  await expect.poll(() => readMap(page)).toEqual(home);
});

test('project deep links and each Base view return to the current membership', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const tree = (await client(request).get('/api/workspaces?tree=true')).folders;
  const project = tree.find((row: any) => row.id === base.id).children[0];
  await page.goto('/workspaces/' + project.folder_slug + '?mode=files');
  await expect(command(page, 'files')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(command(page, 'files')).toHaveAttribute('aria-pressed', 'true');
  await expect(crumb(page)).toHaveAttribute('href', '/workspaces/' + base.slug + '?mode=details');
  await crumb(page).click();
  for (const mode of ['details', 'files', 'tickets', 'map']) {
    await command(page, mode).click();
    await expect(command(page, mode)).toHaveAttribute('aria-pressed', 'true');
    if (mode === 'files') {
      await page
        .locator('.wf-tree [role=treeitem]')
        .filter({ hasText: project.name })
        .click({ position: { x: 60, y: 15 } });
      await page
        .locator('.wf-preview')
        .getByRole('link', { name: 'Open workspace', exact: true })
        .click();
    } else {
      await destination(page, project.id).click();
    }
    await expect(destination(page, project.id)).toHaveAttribute('aria-current', 'page');
    await expect(crumb(page)).toHaveText('Shortlist Base');
    await backLink(page).click();
    await expect(command(page, mode)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.goto('/workspaces/' + base.slug + '?mode=files');
  await expect(command(page, 'files')).toHaveAttribute('aria-pressed', 'true');
});

test('Home Files opens a project and navigation survives unavailable reads', async ({
  page,
  request
}) => {
  const { get } = client(request);
  const rows = (await get('/api/workspaces?tree=true')).folders;
  const base = rows.find((row: any) => row.navigation_kind === 'music');
  const project = base.children[0];
  await page.goto('/?view=tree');
  const row = (id: string) => page.locator('[data-tree-row="' + id + '"]');
  await row(base.id).press('Enter');
  await row(project.id).click({ button: 'right' });
  await page.locator('[data-tree-menu-action="open-page"]').click();
  await expect(crumb(page)).toHaveText(base.name);
  await page.route('**/api/workspaces?tree=true', route =>
    route.fulfill({ status: 503, body: 'Unavailable' })
  );
  await page.reload();
  await expect(places(page)).toContainText('Places unavailable');
  await expect(backLink(page)).toHaveCount(0);
  await expect(crumb(page)).toHaveCount(0);
  await page.unroute('**/api/workspaces?tree=true');
  await page.route('**/assistant-program/library/summary', route =>
    route.fulfill({ status: 503, body: 'Unavailable' })
  );
  await page.goto('/?view=map');
  await expect(district(page, base.id)).toContainText('Song count unavailable');
  await expect(district(page, base.id)).toContainText('1 workspace');
  await district(page, base.id).locator('[data-group-open]').click();
  await command(page, 'map').click();
  await expect(mapCount(page)).toHaveText('1 workspace · Song count unavailable');
  await expect(tile(page, project.id)).toBeVisible();
  await shot(page, '14-missing-count');
  await tile(page, project.id).press('Enter');
  await expect(backLink(page)).toBeVisible();
});

test('ordinary nested group shares a name safely with a Base', async ({ page, request }) => {
  const { get, post } = client(request);
  const rows = (await get('/api/workspaces?tree=true')).folders;
  const music = rows.find((row: any) => row.navigation_kind === 'music');
  const parent =
    rows.find((row: any) => row.name === 'Plans') ||
    (await post('/api/workspaces', { name: 'Plans', kind: 'group', unstaffed_group: true })).folder;
  const child =
    parent.children?.find((row: any) => row.name === music.name) ||
    (
      await post('/api/workspaces', {
        name: music.name,
        parent_id: parent.id,
        kind: 'group',
        unstaffed_group: true
      })
    ).folder;
  await page.goto('/?view=map');
  const toggle = places(page).locator('[data-expand="' + parent.id + '"]');
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(destination(page, child.id)).toHaveAttribute('title', 'Shortlist Base · Group');
  await expect(destination(page, music.id)).toHaveAttribute('title', 'Shortlist Base · Base');
  await shot(page, '15-same-name');
  await destination(page, child.id).click();
  const hiring = page.getByRole('dialog', { name: 'Hire a group manager' });
  await expect(page.locator('[data-destination="' + child.id + '"]')).toHaveAttribute(
    'aria-current',
    'page'
  );
  await expect(backLink(page)).toHaveCount(0);
  await expect(page.locator('.interest-base')).toHaveCount(0);
  await hiring.getByRole('button', { name: 'Cancel' }).click();
  await expect(destination(page, '')).toHaveAttribute('aria-current', 'page');
  await destination(page, music.id).click();
  await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
  await destination(page, rows.find((row: any) => row.designation === 'personal_hq').id).click();
  await expect(page.locator('body')).toHaveAttribute('data-guided-hq', /.+/);
});

test.describe('touch', () => {
  test.use({ hasTouch: true });
  test('narrow dark menu and project path keep memberships, teams, access and source files unchanged', async ({
    page,
    request
  }) => {
    const { get } = client(request);
    const before = async () => {
      const rows = (await get('/api/workspaces')).folders;
      const details = await Promise.all(
        rows.map(({ id }: { id: string }) => get('/api/workspaces/' + id))
      );
      return details
        .map((w: any) => ({
          id: w.id,
          parent_id: w.parent_id,
          name: w.name,
          folder_slug: w.folder_slug,
          kind: w.kind,
          status: w.status,
          owner: w.owner_user_id,
          team: [w.agent_count, w.agent_instances, w.entry_agent_name],
          links: [w.directory_references, w.link_access, w.primary_directory_id],
          access: [
            w.installed_capabilities,
            w.mcp_bindings,
            w.skill_bindings,
            w.agent_mcp_access,
            w.agent_skill_access
          ],
          work: [w.ticket_counts, w.tasks?.map((ticket: any) => [ticket.id, ticket.status])],
          project: w.assistant_program?.link
        }))
        .sort((a: any, b: any) => a.id.localeCompare(b.id));
    };
    const initial = await before();
    const locate = (name: string) => initial.find((w: any) => w.name === name);
    const group = locate('Plans');
    const ordinary = initial.find(
      (w: any) => w.parent_id === group.id && w.name === 'Shortlist Base'
    );
    const project = locate('Night bus demo');
    expect(project.project?.station_workspace_id).toBe(project.parent_id);
    const writes: string[] = [];
    page.on('request', r => {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method())) {
        const path = new URL(r.url()).pathname;
        if (
          /^\/api\/workspaces(?:$|\/[^/]+(?:$|\/(?:template-setup\/start|roles|tasks|tickets|members|directory-references|agent-mcp-access|agent-skill-access|assistant-program\/project\/confirm)(?:\/|$)))/.test(
            path
          )
        )
          writes.push(r.method() + ' ' + path);
      }
    });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?view=map');
    await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
    const open = async (id: string) => {
      await menu(page).tap();
      await destination(page, id).tap();
      await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id);
    };
    await open(locate('Desktop').id);
    await menu(page).tap();
    await places(page)
      .locator('[data-expand="' + group.id + '"]')
      .tap();
    await shot(page, '16-touch');
    await destination(page, ordinary.id).tap();
    const hiring = page.getByRole('dialog', { name: 'Hire a group manager' });
    await hiring.getByRole('button', { name: 'Cancel' }).tap();
    await expect(page).toHaveURL(/\/\?view=map$/);
    await open(locate('Sketchbook').id);
    await open(project.id);
    await expect(backLink(page)).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        backLink(page).evaluate(link => {
          const rect = link.getBoundingClientRect();
          return link.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 2)
          );
        })
      )
      .toBe(true);
    await expect(crumb(page)).toHaveText('Shortlist Base');
    await shot(page, '17-touch-project');
    await backLink(page).tap();
    await expect(page.locator('.music-base-library')).toContainText('48 songs listed');
    await command(page, 'map').tap();
    await expect(mapCount(page)).toHaveText('1 workspace · 48 songs listed');
    await mapCount(page).evaluate(element => element.scrollIntoView({ block: 'center' }));
    await expect(mapCount(page)).toBeInViewport();
    await shot(page, '18-touch-base');
    expect(writes).toEqual([]);
    expect(await before()).toEqual(initial);
    expect(changedFiles(join(sandbox!, 'home'))).toEqual([]);
  });
});

test('return from another tab rechecks nested membership and never starts setup on a failed read', async ({
  page,
  request
}) => {
  const folders = (await client(request).get('/api/workspaces?tree=true')).folders;
  const base = folders.find((row: any) => row.navigation_kind === 'music');
  const project = base.children[0];
  const setupCalls: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/template-setup/start')) setupCalls.push(req.url());
  });
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      if (key === 'ori.base.next') throw new Error('Blocked session storage');
      return read.call(this, key);
    };
  });
  const treeURL = '**/api/workspaces?tree=true';
  await page.route(treeURL, route => route.fulfill({ json: { folders } }));
  await page.goto('/workspaces/' + project.folder_slug + '?mode=files');
  await expect(crumb(page)).toHaveText(base.name);
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const albums = {
    id: 'albums-local',
    name: 'Albums',
    kind: 'group',
    folder_slug: 'my-albums',
    parent_id: base.id,
    children: [{ ...project, parent_id: 'albums-local' }]
  };
  base.children = [albums];
  base.folder_slug = 'renamed-in-second-tab';
  await focus();
  await expect(backLink(page)).toHaveAttribute(
    'href',
    '/workspaces/renamed-in-second-tab?mode=details'
  );
  await expect(page.locator('[data-base-path] a[href="/workspaces/my-albums"]')).toHaveText(
    'Albums'
  );
  base.children = [];
  folders.push({ ...albums, parent_id: '' });
  await focus();
  await expect(crumb(page)).toHaveAttribute('href', '/workspaces/my-albums');
  await expect(backLink(page)).toHaveCount(0);
  await page.unroute(treeURL);
  await page.route(treeURL, route => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.reload();
  await expect(places(page)).toContainText('Places unavailable');
  await page.waitForFunction(() => (window as any).workspaceDetail?.initialListsLoaded);
  await expect(backLink(page)).toHaveCount(0);
  expect(setupCalls).toEqual([]);
});
