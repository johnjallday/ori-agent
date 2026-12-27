import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  client,
  findBase,
  rememberScan,
  sandboxHome,
  seedMusicBase
} from './helpers/music-shortlist-base';

// Opt in on an isolated server with the reviewed Music and REAPER releases.
// Reuse the same sandbox for the sequential checkpoints.
const sandbox = process.env.ORI_PROJECT_SANDBOX;
test.skip(!sandbox, 'Disposable Music demo only');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120_000 });
const sheet = (page: Page) => page.locator('dialog.music-project[open]');
const press = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name, exact: true }).click();
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `${process.env.ORI_PROJECT_SHOTS || 'test-results/music-review'}/${name}.png`,
    animations: 'disabled'
  });
const overview = async (page: Page, slug: string) => {
  await page.goto('/workspaces/' + slug + '?mode=details', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.music-base-shortlist')).toBeVisible({ timeout: 30000 });
};
const choose = (page: Page) =>
  page.locator('.music-base-shortlist').getByRole('button', { name: 'Choose a project' }).click();
test.beforeEach(async ({ page, request }) => {
  const home = await sandboxHome(request, sandbox!);
  expect(home).toBe(realpathSync(sandbox!));
  await installLocalCdn(page);
  page.setDefaultTimeout(12000);
});

test('prepare a disposable shortlist', async ({ page, request }) => {
  const base = await seedMusicBase(request, sandbox!);
  writeFileSync(join(base.home, 'Music', 'Music 02', 'Earlier.rpp'), 'earlier', { flag: 'wx' });
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Start from scratch');
  await expect(sheet(page)).toContainText('no linked folder');
  await shot(page, '01-scratch');
  await press(page, 'Cancel');
  await rememberScan(page, request, base.id);
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Link folders\s*List/ }).click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  if (await page.getByRole('button', { name: 'Start song list' }).isVisible())
    await page.getByRole('button', { name: 'Start song list' }).click();
  await links.getByRole('checkbox', { name: /^Music/ }).check();
  await links.getByRole('button', { name: 'Review 1 folder' }).click();
  await links.getByRole('button', { name: 'Link & list songs' }).click();
  await expect(page.locator('.music-base-library')).toContainText('12 songs listed', {
    timeout: 30000
  });
  const { get, post } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const rows = (await get(api + '/library/projects?view=current&folder_sections=1&sort=name')).rows;
  for (const row of rows.slice(0, 3))
    await post(api + '/library/projects/' + row.id + '/star', { starred: true });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'idea',
    title: 'Night bus',
    text: 'Try a quiet opening',
    entry_id: rows[0].id
  });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'reference',
    title: 'Drum sound',
    address: 'https://example.com/withheld',
    text: 'Private link'
  });
});

const localModel = process.env.ORI_PROJECT_LOCAL_MODEL;
test('manual selection stays available before a manager is hired', async ({ page, request }) => {
  const base = await findBase(request);
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Explore shortlist');
  await expect(sheet(page)).toContainText('You can choose a song yourself');
  await press(page, 'Music 01');
  await expect(sheet(page)).toContainText('Music 01.rpp');
  await press(page, 'Cancel');
});

test('a local manager suggests two different songs with only selected material', async ({
  page,
  request
}) => {
  test.skip(!localModel, 'Opt in with a local LM Studio model and disposable songs');
  test.setTimeout(240000);
  const base = await findBase(request);
  const { get, post } = client(request);
  const root = '/api/workspaces/' + base.id;
  const api = root + '/assistant-program';
  const folders = async () =>
    (await get('/api/workspaces')).folders.filter((f: any) => f.parent_id === base.id);
  expect(await folders()).toEqual([]);
  const role = (await get(root + '/roles')).roles.roles.find(
    (r: any) => r.role_id === 'portfolio_manager'
  );
  if (role.state === 'empty') {
    const hire = await request.put(root + '/roles/portfolio_manager', {
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
      data: { name: 'Music Portfolio Manager', provider: 'lmstudio', model: localModel }
    });
    expect(hire.ok(), await hire.text()).toBeTruthy();
  }
  const offer = await post(api + '/project/advice-options', {});
  expect(offer.provider).toEqual('lmstudio');
  expect(offer.model).toEqual(localModel);
  expect(offer.songs.map((s: any) => s.name).sort()).toEqual(['Music 01', 'Music 02', 'Music 03']);
  const idea = (await get(api + '/collected')).collected.items.find(
    (i: any) => i.title === 'Night bus'
  );
  expect(idea.text).toEqual('Try a quiet opening');
  const sent: any[] = [];
  await page.route('**/assistant-program/project/advise', async route => {
    const data = route.request().postDataJSON();
    expect(data.version).toBe(offer.version);
    expect(data.material).toEqual([{ id: idea.id, version: idea.version }]);
    expect(data.songs).toHaveLength(sent.length === 0 ? 2 : 1);
    for (const s of data.songs) expect(offer.songs).toContainEqual(expect.objectContaining(s));
    sent.push(data);
    await route.continue();
  });
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Explore shortlist');
  const ask = async () => {
    await sheet(page).getByLabel('Direction').selectOption('experiment');
    await sheet(page)
      .getByLabel(/Night bus/)
      .check();
    await expect(sheet(page).getByLabel(/Drum sound/)).not.toBeChecked();
    const response = page.waitForResponse('**/assistant-program/project/advise', {
      timeout: 100000
    });
    await sheet(page)
      .getByRole('button', { name: /^Ask manager/ })
      .click();
    const answer = await response;
    expect(answer.ok(), await answer.text()).toBeTruthy();
    await expect(sheet(page)).toContainText('A suggestion from Music Portfolio Manager');
    await expect(sheet(page)).toContainText((await answer.json()).reason);
    return sheet(page).locator('h3').innerText();
  };
  await expect(sheet(page)).toContainText(localModel!);
  await expect(sheet(page).getByRole('button', { name: 'Ask manager' })).toBeDisabled();
  await sheet(page).getByLabel('Music 01', { exact: true }).check();
  await sheet(page).getByLabel('Music 02').check();
  await sheet(page)
    .getByLabel(/Night bus/)
    .check();
  await shot(page, '04-share');
  const first = await ask();
  expect(['Music 01', 'Music 02']).toContain(first);
  await shot(page, '05-suggestion');
  await press(page, 'Review workspace');
  await expect(sheet(page).getByLabel(/Night bus/)).not.toBeChecked();
  await press(page, 'Back');
  await press(page, 'Try another');
  await expect(sheet(page).getByLabel(new RegExp('^' + first))).toBeDisabled();
  await expect(sheet(page).getByLabel(/Night bus/)).not.toBeChecked();
  await sheet(page).getByLabel('Music 03').check();
  expect(await ask()).toBe('Music 03');
  await shot(page, '06-another');
  await press(page, 'Keep on shortlist');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.music-base-shortlist')).toContainText('Shortlist (3)');
  expect(sent).toHaveLength(2);
  expect(await folders()).toEqual([]);
});

test('review one exact file, go back and cancel without a grant', async ({ page, request }) => {
  const base = await findBase(request);
  await overview(page, base.slug);
  const summary = page.locator('.music-add > summary');
  await summary.click();
  await page.getByRole('button', { name: /^Choose a project\s*Review/ }).click();
  await sheet(page)
    .getByRole('button', { name: /^Music 02/ })
    .click();
  await expect(sheet(page).getByLabel('Project file')).toHaveValue('');
  await sheet(page).getByLabel('Project file').selectOption('Earlier.rpp');
  await expect(sheet(page).getByRole('button', { name: 'Review choices' })).toBeDisabled();
  await sheet(page)
    .getByLabel(/Allow project folder/)
    .check();
  await sheet(page).getByLabel(/Goal/).fill('Finish the bridge');
  await sheet(page)
    .getByLabel(/Night bus/)
    .check();
  await shot(page, '02-review');
  await press(page, 'Review choices');
  await expect(sheet(page)).toContainText('Earlier.rpp');
  await expect(sheet(page)).not.toContainText('Drum sound');
  await press(page, 'Back');
  await expect(sheet(page).getByLabel(/Goal/)).toHaveValue('Finish the bridge');
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();
  await expect(page.getByRole('region', { name: 'Linked workspaces', exact: true })).toContainText(
    'No workspaces yet'
  );
  await page.getByRole('button', { name: /^All 12 songs/ }).click();
  await page.getByRole('button', { name: 'Review workspace for Music 01', exact: true }).click();
  await expect(sheet(page)).toContainText('Music 01.rpp');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(await sheet(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await shot(page, '03-song-list-narrow');
  await press(page, 'Cancel');
});

test('a changed project needs a fresh review and a lost reply recovers the same child', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const home = await sandboxHome(request, sandbox!);
  const before = (await get('/api/workspaces')).folders;
  const originals = (await get(api + '/collected')).collected.items;
  let assistant = '';
  if (localModel) {
    await post('/api/settings/system-model', { provider: 'lmstudio', model: localModel });
    const { sharing } = await get(api + '/library/staffing');
    if (sharing.state === 'none')
      await post(api + '/library/sharing', {
        request_id: randomUUID(),
        enabled: true,
        hire: true,
        team_digest: sharing.team_digest
      });
    assistant = (await get(api + '/library/staffing')).sharing.agent_name;
    expect(assistant).toBeTruthy();
  }
  const name = 'Music 01';
  const path = join(home, 'Music', name, name + '.rpp');
  const visits: string[] = [];
  page.on('request', r => {
    if (r.url().includes('example.com/withheld')) visits.push(r.url());
  });
  await overview(page, base.slug);
  const fill = async () => {
    await sheet(page).getByLabel('Workspace name').fill('Night bus demo');
    if (assistant) {
      const approved = sheet(page).getByLabel(new RegExp('^Add ' + assistant));
      await expect(approved).not.toBeChecked();
      await approved.check();
    }
    await sheet(page).getByLabel(/Goal/).fill('Finish the bridge');
    await sheet(page)
      .getByLabel(/Allow project folder/)
      .check();
    await sheet(page)
      .getByLabel(/Night bus/)
      .check();
    await sheet(page)
      .getByLabel(/Drum sound/)
      .check();
    await sheet(page)
      .getByLabel(/Drum sound/)
      .uncheck();
    await press(page, 'Review choices');
    await expect(sheet(page).getByRole('button', { name: 'Create workspace' })).toBeVisible();
  };
  await choose(page);
  await sheet(page)
    .getByRole('button', { name: /^Music 01/ })
    .click();
  await fill();
  expect(realpathSync(path)).toBe(path);
  const file = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_APPEND);
  try {
    expect(fstatSync(file).nlink).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('unchanged Music 01');
    writeFileSync(file, ' changed before confirm');
  } finally {
    closeSync(file);
  }
  await press(page, 'Create workspace');
  await expect(sheet(page)).toContainText('Review needed');
  expect((await get('/api/workspaces')).folders.length).toBe(before.length);
  await shot(page, '07-stale');
  await press(page, 'Review again');
  await fill();
  await shot(page, '08-confirm');
  let accepted: any;
  await page.route(
    '**/assistant-program/project/confirm',
    async route => {
      const response = await route.fetch();
      accepted = await response.json();
      if (!response.ok()) {
        console.log('confirm failed', response.status(), accepted);
        return route.fulfill({ response });
      }
      return route.abort('failed');
    },
    { times: 1 }
  );
  await press(page, 'Create workspace');
  await expect(sheet(page).getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 20000 });
  expect(accepted.workspace_id).toBeTruthy();
  await shot(page, '09-retry');
  // A conflict during reconciliation must keep the original retry handle.
  await page.route(
    '**/assistant-program/project/confirm',
    route =>
      route.fulfill({
        status: 409,
        json: { reason: 'unfinished', error: 'A catalog write was interrupted.' }
      }),
    { times: 1 }
  );
  await press(page, 'Retry');
  await expect(sheet(page)).toContainText('A catalog write was interrupted.');
  await shot(page, '17-unfinished');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await choose(page);
  await press(page, 'Retry');
  await expect(page).toHaveURL(new RegExp(accepted.route));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Night bus demo', { exact: true }).first()).toBeVisible({
    timeout: 20000
  });
  await shot(page, '10-created');
  const folders = (await get('/api/workspaces')).folders;
  expect(folders.length).toBe(before.length + 1);
  const child = folders.find((f: any) => f.id === accepted.workspace_id);
  expect(child.parent_id).toBe(base.id);
  const copies = (await get('/api/workspaces/' + child.id + '/notes')).notes;
  expect(copies.map((n: any) => n.name)).toEqual(['Night bus']);
  expect(originals.some((n: any) => n.id === copies[0].id)).toBe(false);
  // The related song's display name follows its new workspace. The note,
  // its relation by ID, and its content/version are unchanged.
  const original = (n: any) => ({ ...n, song: n.song?.entry_id });
  expect((await get(api + '/collected')).collected.items.map(original)).toEqual(
    originals.map(original)
  );
  const saved = JSON.parse(
    readFileSync(
      join(
        home,
        'Ori Workspaces',
        base.slug,
        'sub-workspaces',
        child.folder_slug,
        'workspace.json'
      ),
      'utf8'
    )
  );
  expect(saved.mission).toBe('Finish the bridge');
  expect(saved.goal_first_run_pending).toBeFalsy();
  expect(saved.tasks || []).toHaveLength(0);
  expect(saved.scheduled_tasks || []).toHaveLength(0);
  expect((saved.agent_instances || []).map((a: any) => a.name)).toEqual(
    assistant ? [assistant] : []
  );
  expect(saved.runtime_state.selected_mode_id).toBe('file_only');
  expect(saved.runtime_state.grants || []).toEqual([]);
  expect(saved.allow_native_mcp_cli).toBeFalsy();
  expect(saved.directory_references.map((r: any) => r.path)).toEqual([join(home, 'Music', name)]);
  expect(saved.shared_data.project_entry.relative_path).toBe(name + '.rpp');
  expect(saved.setup_wizard_progress.steps[0].selected_option).toBe('file_only');
  expect(readFileSync(path, 'utf8')).toBe('unchanged Music 01 changed before confirm');
  const rows = (await get(api + '/library/projects?view=shortlist&folder_sections=1')).rows;
  expect(rows.length).toEqual(3);
  const row = rows.find((r: any) => r.name === 'Night bus demo' || r.name === name);
  expect((await post(api + '/project/options', { entry_id: row.id })).route).toBe(accepted.route);
  await overview(page, base.slug);
  await choose(page);
  await sheet(page).getByRole('searchbox').fill('Night bus demo');
  await sheet(page)
    .getByRole('button', { name: /^Night bus demo/ })
    .click();
  await expect(page).toHaveURL(new RegExp(accepted.route));
  expect((await get('/api/workspaces')).folders.length).toBe(folders.length);
  expect((await get('/api/workspaces/' + child.id + '/notes')).notes).toEqual(copies);
  expect(visits).toEqual([]);
});

test('manual scratch works without a model or a project folder', async ({ page, request }) => {
  const base = await findBase(request);
  const home = await sandboxHome(request, sandbox!);
  const { get, post } = client(request);
  await post('/api/settings/system-model', { provider: '', model: '' });
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Start from scratch');
  await sheet(page).getByLabel('Workspace name').fill('Blank slate');
  await sheet(page).getByLabel(/Goal/).fill('Draft an intro');
  await press(page, 'Review choices');
  await press(page, 'Create workspace');
  await expect(page).toHaveURL(/workspaces\/blank-slate/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const child = (await get('/api/workspaces')).folders.find((f: any) => f.name === 'Blank slate');
  const saved = JSON.parse(
    readFileSync(
      join(
        home,
        'Ori Workspaces',
        base.slug,
        'sub-workspaces',
        child.folder_slug,
        'workspace.json'
      ),
      'utf8'
    )
  );
  expect(saved.mission).toBe('Draft an intro');
  expect(saved.goal_first_run_pending).toBeFalsy();
  for (const key of ['tasks', 'agent_instances', 'directory_references', 'scheduled_tasks'])
    expect(saved[key] || []).toHaveLength(0);
  await shot(page, '11-blank');
});

test('Studio resumes after a project review and direct creation keeps its own wizard', async ({
  page,
  request
}) => {
  const base = await findBase(request);
  await overview(page, base.slug);
  const start = page.getByRole('button', { name: /^(Set up my studio|Continue setup)$/ }).first();
  await start.focus();
  await page.keyboard.press('Enter');
  const studio = page.locator('dialog.music-journey[open]');
  const step = await studio.locator('[aria-current=step]').innerText();
  const finishLater = async () => {
    const old = await start.elementHandle();
    await studio.getByRole('button', { name: 'Finish later' }).click();
    await old.waitForElementState('hidden');
    await expect(page.getByRole('button', { name: 'Continue setup' }).first()).toBeVisible();
  };
  await finishLater();
  await choose(page);
  await press(page, 'Start from scratch');
  await press(page, 'Cancel');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Continue setup' }).first().click();
  await expect(studio.locator('[aria-current=step]')).toHaveText(step, { useInnerText: true });
  await shot(page, '12-studio');
  await finishLater();
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^New workspace\s*For/ }).click();
  const modal = page.locator('#addFolderModal');
  await expect(modal).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  const next = modal.locator('#wizardNextBtn');
  await next.click();
  await modal.locator('#folderNameInput').fill('Direct blank');
  await next.click();
  await modal.getByRole('checkbox', { name: 'Create without agents' }).check();
  await next.click();
  const review = modal.locator('#workspaceCreationReviewPanel');
  await review.getByRole('button', { name: 'Use automatic placement' }).click();
  await shot(page, '13-direct');
  await review.locator('[data-placement-action="confirm"]').click();
  await expect(modal).toBeHidden();
  await expect
    .poll(
      async () =>
        (await client(request).get('/api/workspaces')).folders.find(
          (f: any) => f.name === 'Direct blank'
        )?.parent_id
    )
    .toBe(base.id);
});

test('a disabled provider cannot complete an open review', async ({ page, request }) => {
  const base = await findBase(request);
  const { get, post } = client(request);
  const folders = async () => (await get('/api/workspaces')).folders.length;
  const count = await folders();
  await overview(page, base.slug);
  await choose(page);
  await sheet(page)
    .getByRole('button', { name: /^Music 03/ })
    .click();
  await sheet(page)
    .getByLabel(/Allow project folder/)
    .check();
  await press(page, 'Review choices');
  await expect(sheet(page).getByRole('button', { name: 'Create workspace' })).toBeVisible();
  await post('/api/plugins/music-project-management/disable', {});
  try {
    await press(page, 'Create workspace');
    await expect(sheet(page)).toContainText('Review needed');
    expect(await folders()).toBe(count);
    await shot(page, '14-unavailable');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByText('its plugin is disabled')).toBeVisible({ timeout: 30000 });
    await expect(page.locator('.music-add')).toHaveCount(0);
  } finally {
    await post('/api/plugins/music-project-management/enable', {});
  }
});
