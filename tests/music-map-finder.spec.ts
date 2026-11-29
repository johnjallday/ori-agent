import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { musicHomeSnapshot } from './helpers/music-home-placement';
import { libraryJSON, sourceHashes } from './helpers/project-library-browser-fixture';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_MUSIC_FINDER_SANDBOX || '';
const evidence = 'tasks/evidence-workspace-context-find';
const base = '/api/workspaces/finder-home/assistant-program/library';
const home = '/workspaces/music-production-home?mode=map';
test.skip(!sandbox, 'Requires a disposable, worktree-owned Music + REAPER sandbox');
test.beforeAll(async ({ request }) => {
  expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const installed = await libraryJSON(await request.get('/api/plugins'));
  const music = installed.plugins.find((p: any) => p.name === 'music-project-management');
  expect(realpathSync(music.install_dir)).toBe(
    join(realpathSync(sandbox), 'plugin-source', 'music-project-management')
  );
  expect((await libraryJSON(await request.get('/api/settings/system-model'))).configured).toBe(
    false
  );
  const root = join(realpathSync(sandbox), 'finder-fixture');
  if (!existsSync(root))
    execFileSync(
      'go',
      ['test', './internal/projectlibrary', '-count=1', '-run', '^TestExportMapFinderFixture$'],
      { env: process.env }
    );
  if (!(await request.get('/api/workspaces/finder-home')).ok()) {
    await libraryJSON(await request.post('/api/onboarding/skip'));
    for (const name of ['music-production-home', 'ep-workspace', 'old-workspace'])
      await libraryJSON(
        await request.post('/api/workspaces/import', {
          data: { path: join(root, 'exports', name) }
        })
      );
  }
  if ((await libraryJSON(await request.get('/api/workspaces/finder-child'))).parent_id) return;
  await libraryJSON(
    await request.patch('/api/workspaces/finder-stale', { data: { parent_id: 'finder-home' } })
  );
  const plan = await libraryJSON(
    await request.post('/api/workspaces/template-agent-plan', {
      data: { group_roster: true, group_name: 'Records' }
    })
  );
  const manager = plan.agents[0];
  const body = await libraryJSON(
    await request.post('/api/workspaces', {
      data: {
        name: 'Records',
        kind: 'group',
        parent_id: 'finder-home',
        group_roster: true,
        create_template_agents: true,
        template_agent_review: {
          version: 1,
          plan_revision: plan.revision,
          expectations: [{ index: 0, name: manager.name, action: manager.action }]
        }
      }
    })
  );
  await libraryJSON(
    await request.patch('/api/workspaces/finder-child', {
      data: { parent_id: (body.folder || body.workspace || body).id }
    })
  );
});
test('music Dashboard resumes the saved note before Map without changing the library', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.addInitScript(() => localStorage.setItem('oriWorkspaceCommandViewMode', 'map'));
  await page.goto(home.split('?')[0]);
  const dashboard = page.getByRole('button', { name: 'Dashboard', exact: true });
  await expect(dashboard).toHaveAttribute('aria-pressed', 'true');
  const desk = page.getByRole('region', { name: 'Project dashboard' });
  const session = desk.getByRole('article').filter({ hasText: 'Kept take 3' });
  await expect(session).toContainText('Next step: Comp the bridge.');
  await expect(desk.getByRole('heading', { name: 'Recently saved' })).toBeVisible();
  await expect(
    desk.locator('.ws-music-save').getByRole('button', { name: 'Open workspace' })
  ).toBeVisible();
  await desk.screenshot({ path: 'tasks/evidence-music-project-resume/dashboard.png' });
  await session.getByRole('button', { name: 'Open workspace' }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/ep-workspace$/);
  await page.goto(home);
  const menu = page.locator('[data-cmd-add-workspace] > summary');
  await menu.press('Enter');
  await expect(page.getByRole('button', { name: 'From a folder…' })).toBeVisible();
  await menu
    .locator('..')
    .locator('.ws-cmd-disclosure-body')
    .screenshot({ path: 'tasks/evidence-music-project-resume/folder-menu.png' });
});

test('music Dashboard cancels library-only setup without adopting a song', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = async () =>
    libraryJSON(await request.get(`${base}/projects?folder_sections=1&text=Night`));
  const before = await snapshot();
  await page.goto(home.split('?')[0]);
  const desk = page.getByRole('region', { name: 'Project dashboard' });
  const song = desk.locator('.ws-music-save').filter({ hasText: '/ Demo' });
  await song.getByRole('button', { name: 'Set up workspace…' }).press('Enter');
  const sheet = page.locator('[data-library-sheet="finder-home"]');
  await expect(sheet.getByRole('radio')).toHaveCount(2);
  await expect(sheet.locator('input[type="radio"]:checked')).toHaveCount(0);
  await sheet.screenshot({ path: 'tasks/evidence-music-project-resume/setup-review-narrow.png' });
  await sheet.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(sheet).toHaveCount(0);
  await expect(song.getByRole('button', { name: 'Set up workspace…' })).toBeFocused();
  expect(await snapshot()).toEqual(before);
  await song.evaluate(row => row.scrollIntoView({ block: 'center' }));
  await song.screenshot({ path: 'tasks/evidence-music-project-resume/dashboard-narrow.png' });
});

test('music Dashboard dispatches only a sandboxed targeted request to REAPER', async ({ page }) => {
  test.skip(
    process.env.ORI_TEST_VERIFIED_REAPER !== '1',
    'requires a signed REAPER installation and the no-desktop finder sandbox'
  );
  await installLocalCdn(page);
  await page.goto(home.split('?')[0]);
  const session = page.getByRole('article').filter({ hasText: 'Kept take 3' });
  const posted = page.waitForRequest(r => r.url().endsWith('/projects/EP/open-in-reaper'));
  await session.getByRole('button', { name: 'Open in REAPER' }).press('Enter');
  expect((await posted).postDataJSON()).toEqual({ workspace_id: 'finder-child' });
  await expect(session.getByRole('status')).toContainText(
    'Request verified. Desktop launches are disabled'
  );
  await expect(page).toHaveURL(/\/workspaces\/music-production-home$/);
  await session.screenshot({ path: 'tasks/evidence-music-project-resume/suppressed-open.png' });
});

const find = (page: Page) => page.getByRole('button', { name: 'Find on map', exact: true });
const finder = (page: Page) => page.getByRole('dialog', { name: 'Find', exact: true });
async function search(page: Page) {
  await find(page).click();
  const dialog = finder(page);
  await dialog.getByRole('searchbox').fill('Night Drive');
  await expect(dialog.getByRole('button', { name: /Night Drive/ })).toHaveCount(2);
  return dialog;
}
test('find a late-page song, distinguish duplicate names and reveal the existing nested building', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const first = await libraryJSON(await request.get(`${base}/projects`));
  expect(first.next_cursor).toBeTruthy();
  expect(first.rows.map((r: any) => r.name)).not.toContain('Night Drive');
  await page.goto(home);
  await find(page).click();
  const dialog = finder(page);
  await expect(dialog.locator('[data-index]')).toHaveCount(25);
  await dialog.getByRole('button', { name: 'More projects' }).press('Enter');
  await expect(dialog.getByRole('button', { name: /^Night Drive/ })).toHaveCount(2);
  await dialog.getByRole('searchbox').fill('Night Drive');
  await expect(dialog.locator('[data-index]')).toHaveCount(2);
  await dialog.screenshot({ path: join(evidence, 'finder.png') });
  await dialog.getByLabel('Recorded stage').selectOption('mixing');
  const ep = dialog.getByRole('button', { name: /Night Drive.*On map.*EP/ });
  await expect(dialog.locator('[data-index]')).toHaveCount(1);
  await ep.press('Enter');
  const card = page.locator('[data-cmd-song-card-slot]');
  await expect(card.getByRole('heading', { name: 'Night Drive' })).toBeVisible();
  await expect(page.locator('.ws-map-tile[data-ws-id="finder-child"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.getByRole('button', { name: 'Group projects by folder' }).click();
  const region = page.getByRole('region', { name: 'Workspaces by folder' });
  const tile = region.locator('[data-folder-workspace="finder-child"]');
  await tile.locator('xpath=ancestor::details/summary').click();
  await find(page).click();
  await ep.press('Enter');
  await expect(tile).toBeVisible();
  await expect(tile).toBeFocused();
});

test('read the recap, visit its notes and workspace, and return to the same selection and camera', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.goto(home);
  const dialog = await search(page);
  await dialog.getByRole('button', { name: /Night Drive.*On map.*EP/ }).click();
  const card = page.locator('[data-cmd-song-card-slot]');
  const resume = card.locator('.music-map-resume');
  await expect(resume).toContainText('Kept take 3');
  await expect(resume).toContainText('Comp the bridge.');
  await expect(resume).toContainText('Observed file save:');
  await card.screenshot({ path: join(evidence, 'resume-card.png') });
  const camera = () => page.evaluate(() => (window as any).OriWorkspaceMap.getCamera());
  // Not just the auto-framed viewport: the producer panned after selection.
  await page.evaluate(() => (window as any).OriWorkspaceMap.panBy(45, 30));
  const before = await camera();
  await resume.getByRole('button', { name: 'View session notes' }).click();
  await expect(page.locator('#projectLibraryPaneTitle')).toHaveText('Night Drive');
  await expect(page.locator('.project-library-session-history')).toContainText('Kept take 3');
  await page.goBack();
  await expect(resume).toContainText('Kept take 3');
  expect(await camera()).toEqual(before);
  await resume.getByRole('button', { name: 'Open workspace' }).click();
  await expect(page).toHaveURL(/\/workspaces\/ep-workspace(?:[?#]|$)/);
  await page.goBack();
  await expect(resume).toContainText('Kept take 3');
  expect(await camera()).toEqual(before);
  await find(page).click();
  await expect(dialog.getByRole('searchbox')).toHaveValue('Night Drive');
});

test('inspect the demo, cancel at explicit file choice, and explain blocked previews', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.goto(home);
  const dialog = await search(page);
  const snapshot = async () =>
    libraryJSON(await request.get(`${base}/projects?folder_sections=1&text=Night`));
  const before = await snapshot();
  await dialog.getByRole('button', { name: /Night Drive.*Library only.*Demo/ }).click();
  const preview = dialog.getByRole('region', { name: 'Project preview' });
  await preview.screenshot({ path: join(evidence, 'demo-preview.png') });
  await preview.getByRole('button', { name: 'Set up on map' }).click();
  const sheet = page.locator('[data-library-sheet="finder-home"]');
  const radios = sheet.getByRole('radiogroup', { name: 'Project file for Night Drive' });
  await expect(radios.getByRole('radio')).toHaveCount(2);
  await expect(radios.locator(':checked')).toHaveCount(0);
  await sheet.screenshot({ path: join(evidence, 'file-choice.png') });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect(sheet).toHaveCount(0);
  expect(await snapshot()).toEqual(before);
  await find(page).click();
  for (const [name, reason] of [
    ['Other format', '(ableton)'],
    ['Offline song', 'last scan did not find']
  ]) {
    await dialog.getByRole('searchbox').fill(name);
    await dialog.getByRole('button', { name: new RegExp(name) }).click();
    await expect(preview).toContainText(reason);
    await expect(preview.getByRole('button', { name: 'Set up on map' })).toHaveCount(0);
  }
});

test('a narrow keyboard round trip and file-choice cancellation leave no work or layout writes', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const capture = async () => {
    const { workspaces, agents, positions } = await musicHomeSnapshot(request);
    const list = await libraryJSON(
      await request.get(`${base}/projects?text=Night&folder_sections=1`)
    );
    return {
      positions,
      projects: list.rows.map((r: any) => [r.id, r.workspace_id, r.connection]),
      revision: list.revision,
      tickets: workspaces.map((w: any) => [w.id, w.parent_id, w.ticket_counts, w.agents]),
      agents: agents.map((a: any) => a.name),
      sources: sourceHashes(join(sandbox, 'finder-fixture', 'Songs'))
    };
  };
  const before = await capture();
  expect(before.projects).toEqual([
    ['Demo', undefined, 'catalog_only'],
    ['EP', 'finder-child', 'connected']
  ]);
  const writes: string[] = [];
  page.on('request', r => {
    const p = new URL(r.url()).pathname;
    if (
      !['GET', 'HEAD', 'OPTIONS'].includes(r.method()) &&
      /(?:workspace-map|library|tasks|tickets|chat|completions|activation|scans)/.test(p)
    )
      writes.push(`${r.method()} ${p}`);
  });
  await page.goto(home);
  await page.getByRole('button', { name: 'Group projects by folder' }).click();
  await find(page).press('Enter');
  const dialog = finder(page);
  await expect(dialog.getByRole('searchbox')).toBeFocused();
  await dialog.getByRole('searchbox').fill('Night Drive');
  const ep = dialog.getByRole('button', { name: /Night Drive.*On map/ });
  await ep.press('Enter');
  const resume = page.locator('.music-map-resume');
  await expect(resume).toContainText('Kept take 3');
  await resume.getByRole('button', { name: 'Open workspace' }).press('Enter');
  await expect(page).toHaveURL(/\/ep-workspace/);
  await page.goBack();
  await expect(page.getByRole('region', { name: 'Workspaces by folder' })).toBeVisible();
  await expect(resume).toContainText('Comp the bridge.');
  await find(page).press('Enter');
  await expect(dialog.getByRole('searchbox')).toHaveValue('Night Drive');
  await dialog.getByRole('button', { name: /Night Drive.*Library only/ }).press('Enter');
  const setup = dialog.getByRole('button', { name: 'Set up on map' });
  await expect(setup).toBeInViewport();
  await dialog.screenshot({ path: join(evidence, 'narrow-preview.png') });
  await setup.press('Enter');
  const sheet = page.locator('[data-library-sheet]');
  await expect(sheet.getByRole('radio')).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(sheet).toHaveCount(0);
  expect(await capture()).toEqual(before);
  expect(writes).toEqual([]);
});

test('group and individual defaults use exact local identities; global headings still navigate', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const tree = await libraryJSON(await request.get('/api/workspaces?tree=true'));
  const group = tree.workspaces
    .find((w: any) => w.id === 'finder-home')
    .children.find((w: any) => w.name === 'Records');
  const d = finder(page);
  await page.goto(`/workspaces/${group.folder_slug}?mode=map`);
  await find(page).press('Enter');
  await expect(d.getByRole('button', { name: 'Workspaces', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await d.getByRole('searchbox').fill('EP workspace');
  await d.getByRole('button', { name: /EP workspace.*Show on map/ }).press('Enter');
  await expect(page.locator('.ws-map-tile[data-ws-id="finder-child"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  // This group result belongs to Records; moving the selected member away
  // invalidates it even when a new member has the old display name.
  const makeMember = async (slug: string) =>
    (
      await libraryJSON(
        await request.post('/api/workspaces', {
          data: { name: 'Spare building', folder_slug: slug, parent_id: group.id }
        })
      )
    ).folder;
  const member = await makeMember('original-building');
  await find(page).click();
  await d.getByRole('searchbox').fill('Spare building');
  const spare = d.getByRole('button', { name: /Spare building.*Show on map/ });
  await expect(spare).toBeVisible();
  await libraryJSON(
    await request.patch(`/api/workspaces/${member.id}`, { data: { parent_id: '' } })
  );
  await makeMember('replacement-building');
  await spare.press('Enter');
  await expect(d.getByRole('status')).toContainText('changed');
  await page.keyboard.press('Escape');
  const makeNote = async () =>
    (
      await libraryJSON(
        await request.post('/api/workspaces/finder-child/notes', {
          data: { name: 'Return sheet', content: '# Recap marker' }
        })
      )
    ).note;
  const before = await makeNote();
  await page.goto('/workspaces/ep-workspace');
  await page.getByRole('button', { name: 'Find', exact: true }).press('Enter');
  await expect(d.getByLabel('Search in')).toHaveValue('');
  await d.getByLabel('Search in').selectOption('finder-child');
  await d.getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(d.getByRole('button', { name: 'Notes', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await d.getByRole('searchbox').fill('Return sheet');
  const note = d.getByRole('button', { name: /Return sheet.*Open note/ });
  await expect(note).toBeVisible();
  expect((await request.delete(`/api/notes/${before.id}`)).ok()).toBe(true);
  const after = await makeNote();
  await note.press('Enter');
  await expect(d.getByRole('status')).toContainText('no longer available');
  await page.goto('/settings');
  await page.keyboard.press('Control+k');
  await d.getByRole('button', { name: 'Notes and headings' }).click();
  await d.getByRole('searchbox').fill('Recap marker');
  await d.getByRole('button', { name: /^Recap marker.*Return sheet/ }).press('Enter');
  await expect(page).toHaveURL(new RegExp(`/notes/${after.id}#Recap%20marker$`));
  await page.goto('/settings');
  await page.keyboard.press('Control+k');
  await d.getByLabel('Search in').selectOption('finder-child');
  await d.getByRole('button', { name: 'Notes', exact: true }).click();
  await d.getByRole('searchbox').fill('Return sheet');
  await note.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/notes/${after.id}$`));
});

test('changing context cancels an in-flight Music read; only explicit choices widen or navigate', async ({
  page
}) => {
  await installLocalCdn(page);
  await page.goto(home);
  const dialog = await search(page);
  await dialog.getByLabel('Recorded stage').selectOption('mixing');
  await expect(dialog.getByRole('button', { name: /Night Drive.*Show on map/ })).toBeVisible();
  let release!: () => void;
  const hold = new Promise<void>(resolve => {
    release = resolve;
  });
  const pending = page.waitForRequest('**/library/projects?*');
  await page.route(
    '**/library/projects?*',
    async route => {
      await hold;
      await route
        .fulfill({ json: { rows: [{ id: 'late', name: 'Late Music result' }], total: 1 } })
        .catch(() => {});
    },
    { times: 1 }
  );
  const widened: string[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/name-search') && !req.postDataJSON()?.scope)
      widened.push(req.url());
  });
  await dialog.getByRole('button', { name: 'Search', exact: true }).press('Enter');
  await pending;
  await dialog.getByLabel('Search in').selectOption('finder-child');
  release();
  await expect(dialog.getByRole('button', { name: 'Notes', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(dialog.getByRole('searchbox')).toHaveValue('Night Drive');
  await expect(dialog.getByLabel('Recorded stage')).toBeHidden();
  const widen = dialog.getByRole('button', { name: 'Search Everywhere for “Night Drive”' });
  await expect(widen).toBeVisible();
  await expect(dialog.getByText('Late Music result')).toHaveCount(0);
  expect(widened).toEqual([]);
  expect(new URL(page.url()).pathname).toBe('/workspaces/music-production-home');
  await widen.press('Enter');
  await expect.poll(() => widened.length).toBe(1);
  await expect(dialog.getByLabel('Search in')).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(find(page)).toBeFocused();
  await page.goto('/settings');
  await page.keyboard.press('Control+k');
  await expect(dialog.getByLabel('Search in')).toHaveValue('');
  await dialog.getByRole('searchbox').fill('Night Drive');
  await dialog.getByLabel('Search in').selectOption('finder-home');
  await dialog.getByRole('button', { name: 'Projects', exact: true }).click();
  await expect(dialog.getByLabel('Recorded stage')).toHaveValue('');
  expect(new URL(page.url()).pathname).toBe('/settings');
  await dialog.getByRole('button', { name: /Night Drive.*EP.*Show on map/ }).press('Enter');
  await expect(page.locator('.ws-map-tile[data-ws-id="finder-child"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.locator('.music-map-resume')).toContainText('Kept take 3');
  await page.screenshot({ path: join(evidence, 'cross-home.png') });
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
});

test('global and scoped Find carry the query to the matching Files view', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const term = 'Slate cue';
  await libraryJSON(
    await request.post('/api/workspaces/finder-child/notes', {
      data: { name: term, content: 'A quiet bridge' }
    })
  );
  await page.goto(home);
  await page.getByRole('button', { name: 'Find', exact: true }).click();
  const d = finder(page);
  await expect(d.getByLabel('Search in')).toHaveValue('');
  await d.getByRole('searchbox').fill(term);
  await expect(d.getByRole('button', { name: /Slate cue.*View in Files/ })).toBeVisible();
  await d.getByRole('button', { name: 'See all results' }).click();
  await expect(page).toHaveURL(/\/\?view=tree$/);
  await expect(page.locator('#cockpitFilesSearchInput')).toHaveValue(term);
  await expect(page.locator('#cockpitTreePane [data-results-group="notes"]')).toContainText(term);
  await page.keyboard.press('Control+k');
  await expect(d.getByLabel('Search in')).toHaveValue('');
  await d.getByLabel('Search in').selectOption('finder-home');
  await expect(d.getByRole('button', { name: 'Files and notes' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await d.getByRole('searchbox').fill(term);
  await expect(d.getByRole('button', { name: /Slate cue.*View in Files/ })).toBeVisible();
  await d.getByRole('button', { name: 'See all results' }).click();
  await expect(page).toHaveURL(/music-production-home\?mode=files$/);
  const input = page.getByRole('searchbox', { name: 'Search this workspace' });
  await expect(input).toHaveValue(term);
  const results = page.getByRole('region', { name: 'Search results', exact: true });
  await results.getByRole('button', { name: /Slate cue/ }).click();
  await expect(page.getByRole('region', { name: 'Search result preview' })).toContainText(
    'A quiet bridge'
  );
  await input.press('Escape');
  await expect(page.getByRole('tree', { name: /contents/i })).toBeVisible();
  await input.fill('Missing slate cue');
  await results.getByRole('button', { name: 'Search Everywhere' }).click();
  await expect(d.getByLabel('Search in')).toHaveValue('');
  await expect(d.getByRole('searchbox')).toHaveValue('Missing slate cue');
});

test('search unavailable is not no matches; a reviewed disconnect invalidates both search and return', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.goto(home);
  const dialog = await search(page);
  const input = dialog.getByRole('searchbox');
  await input.fill('not in the catalog');
  await expect(dialog.getByRole('status')).toHaveText('No matching projects.');
  await page.route(
    '**/library/projects?*',
    r => r.fulfill({ status: 503, json: { message: 'Read unavailable' } }),
    { times: 1 }
  );
  await dialog.getByRole('button', { name: 'Search', exact: true }).press('Enter');
  await expect(dialog.getByRole('status')).toContainText('Search unavailable');
  await input.fill('Old mix');
  const old = dialog.getByRole('button', { name: /Old mix.*On map/ });
  await old.click();
  const resume = page.locator('.music-map-resume');
  await expect(resume).toContainText('No session note yet');
  await resume.getByRole('button', { name: 'Open workspace' }).click();
  await expect(page).toHaveURL(/old-workspace/);
  const second = await page.context().newPage();
  await installLocalCdn(second);
  await second.goto('/settings');
  await second.keyboard.press('Control+k');
  const waiting = finder(second);
  await waiting.getByLabel('Search in').selectOption('finder-home');
  await waiting.getByRole('button', { name: 'Projects', exact: true }).click();
  await waiting.getByRole('searchbox').fill('Old mix');
  const stale = waiting.getByRole('button', { name: /Old mix.*On map/ });
  await expect(stale).toBeVisible();
  // A separate operator changes the link, after both real search reads. Keep
  // the workspace itself; never bypass the Home's required disconnect review.
  const program = '/api/workspaces/finder-home/assistant-program';
  const { state_revision } = await libraryJSON(await request.get(program));
  const review = await libraryJSON(
    await request.post(`${program}/disconnect/review`, {
      data: { project_workspace_id: 'finder-stale', state_revision }
    })
  );
  await libraryJSON(
    await request.post(`${program}/disconnect/commit`, {
      data: { token: review.token, idempotency_key: 'fixture-disconnect' }
    })
  );
  await stale.press('Enter');
  await expect(waiting.getByRole('status')).toContainText('link changed');
  await expect(second).toHaveURL(/\/settings$/);
  await expect(second.locator('.music-map-resume')).toHaveCount(0);
  await expect(waiting.getByRole('button', { name: 'Set up on map' })).toHaveCount(0);
  await waiting.screenshot({ path: join(evidence, 'stale-link.png') });
  await second.close();
  await page.goBack();
  await expect(page.locator('[data-music-map-notice]')).toContainText(
    'previous selection is unavailable'
  );
  await expect(resume).toHaveCount(0);
  await find(page).press('Enter');
  await expect(input).toHaveValue('Old mix');
});
