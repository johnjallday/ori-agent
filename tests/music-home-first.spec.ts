import { expect, test, type APIResponse } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_HOME_FIRST_SANDBOX;
test.skip(!sandbox, 'requires a fresh isolated demo with the reviewed Music and REAPER providers');
const evidence = 'tasks/evidence-music-home-first';
async function ok(response: APIResponse) {
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
function manifest(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(f =>
      f.isDirectory()
        ? manifest(join(dir, f.name)).map(n => f.name + '/' + n)
        : [
            f.name +
              ':' +
              createHash('sha256')
                .update(readFileSync(join(dir, f.name)))
                .digest('hex')
          ]
    );
}

test('review the same workspace, then set up one song or the eligible shelf together', async ({
  page,
  request
}) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  const root = realpathSync(sandbox!);
  expect(relative(realpathSync(tmpdir()), root)).toMatch(/^ori-home-first\.[^/]+$/);
  mkdirSync(evidence, { recursive: true });
  const path = join(root, 'fixture', 'Ori Music Demo');
  const before = manifest(path);
  const post = async (url: string, data: unknown = {}) => ok(await request.post(url, { data }));
  const get = async (url: string) => ok(await request.get(url));
  const intake = async (name: string, folder = path) => {
    const a = '/api/personal-assistant/folder-agent';
    const picked = await post('/api/folder-picker/select-path', { path: folder });
    const { card } = await post(a + '/choose', { selection_token: picked.selection_token });
    const { folder_agent: started } = await post(a + '/start', {
      choice_token: card.choice_token,
      hire: {
        name,
        provider: 'claude',
        model: process.env.ORI_HOME_FIRST_MODEL || 'claude-sonnet-4-6'
      }
    });
    const base = `${a}/${started.workspace_id}`;
    await expect
      .poll(async () => (await get(base)).folder_agent.state, { timeout: 100_000 })
      .toBe('reported');
    const report = (await get(base)).folder_agent;
    if (report.premise?.state === 'asked') await post(base + '/premise', { answer: 'confirmed' });
    return { id: started.workspace_id, route: started.route || report.route, base };
  };
  const testDownload = process.env.ORI_HOME_FIRST_DOWNLOAD === '1';
  if (testDownload) {
    // The script started this fresh, disposable plugin store with REAPER.
    // Remove that fixture so the shelf exercises the missing-tools path.
    expect((await request.delete('/api/plugins/reaper-plugin')).ok()).toBe(true);
  }
  const home = await intake('Demo Manager');
  const notes = `/api/workspaces/${home.id}/notes`;
  const { note } = await post(notes, {
    name: 'Mix notes',
    content: 'Keep the original drum take.'
  });
  const ticketBase = `/api/workspaces/${home.id}/tickets`;
  const ticket = await post(ticketBase, { state: 'ready', title: 'Check the drum take' });
  const ticketURL = `${ticketBase}/${ticket.id}`;
  await post(ticketURL + '/transition', { to: 'in_progress' });
  const blocked = await request.post(home.base + '/music-home/review', { data: {} });
  expect(blocked.status()).toBe(409);
  expect(await blocked.text()).toMatch(/ticket/);
  await post(ticketURL + '/transition', { to: 'review' });
  await post(ticketURL + '/transition', { to: 'done' });
  const history = (await get(ticketURL)).state_history;
  const program = `/api/workspaces/${home.id}/assistant-program`;
  const library = program + '/library';
  await installLocalCdn(page);
  await page.goto(home.route);
  let review = page.getByRole('button', { name: 'Review Home setup', exact: true }).last();
  if (!(await review.isVisible())) {
    const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
    if (await close.isVisible()) await close.click();
    await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
  }
  review = page
    .locator('.folder-agent-card:visible')
    .getByRole('button', { name: 'Review Home setup', exact: true })
    .last();
  await review.waitFor();
  const card = page
    .locator(`article.folder-agent-card--report[data-workspace-id="${home.id}"]:visible`)
    .last();
  await card.getByRole('button', { name: 'Not now', exact: true }).click();
  expect((await get(program)).is_station).not.toBe(true);
  await review.click();
  if (testDownload) {
    const plugin = async () =>
      (await get('/api/plugins')).plugins.find(
        (p: { name: string }) => p.name === 'music-project-management'
      );
    const download = card.getByRole('button', {
      name: 'Download and enable Music Project Management',
      exact: true
    });
    await expect(download).toBeVisible({ timeout: 30_000 });
    await expect(card.locator('.plugin-trust-report')).toBeVisible();
    await card.screenshot({ path: join(evidence, 'review-plugin.png') });
    await card.getByRole('button', { name: 'Not now', exact: true }).click();
    expect(await plugin()).toBeUndefined();
    await review.click();
    await download.click();
    await expect(card).toContainText('Music Project Management is ready', { timeout: 60_000 });
    expect((await plugin()).enabled).toBe(true);
    expect((await get(program)).is_station).not.toBe(true);
  }
  await expect(card).toContainText('Disconnect');
  await card.screenshot({ path: join(evidence, 'review-home.png') });
  const confirmed = page.waitForResponse(r => r.url().endsWith('/music-home/confirm'));
  await card.getByRole('button', { name: 'Disconnect folder and set up Home' }).click();
  const response = await confirmed;
  expect(response.ok()).toBe(true);
  const token = response.request().postDataJSON().review_token;
  const mapRoute = `${home.route}?mode=map`;
  expect((await response.json()).route).toBe(mapRoute);
  expect((await post(home.base + '/music-home/confirm', { review_token: token })).route).toBe(
    mapRoute
  );
  await expect(page.locator('[data-cmd-view-mode="map"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', home.id);
  expect((await get(program)).is_station).toBe(true);
  expect(
    (await get(`${notes}/${note.id}`)).content ?? (await get(`${notes}/${note.id}`)).note?.content
  ).toContain('original drum');
  expect((await get(ticketURL)).state_history).toEqual(history);
  expect((await get(library + '/roots')).initialized).toBe(false);
  await expect(page).toHaveURL(url => url.searchParams.get('mode') === 'map');
  const folderPrompt = page.getByRole('dialog', { name: 'Add Ori Music Demo to your song shelf?' });
  await expect(folderPrompt).toBeVisible();
  await folderPrompt.screenshot({ path: join(evidence, 'add-folder.png') });
  await folderPrompt.getByRole('button', { name: 'Not now' }).click();
  await page.reload();
  const reviewFolder = page.getByRole('button', { name: 'Review folder: Ori Music Demo' });
  await expect(reviewFolder).toBeVisible();
  await expect(folderPrompt).toHaveCount(0);
  expect((await get(library + '/roots')).initialized).toBe(false);
  // The shelf shares the dismissal, but the review can be resumed on the Map.
  await page.getByRole('link', { name: 'Browse the song shelf' }).click();
  await expect(reviewFolder).toBeVisible();
  await expect(folderPrompt).toHaveCount(0);
  await page.getByRole('link', { name: 'Map', exact: true }).click();
  await reviewFolder.click();
  const initialize = page.getByRole('dialog', { name: 'Start a Home project library?' });
  await expect(page).toHaveURL(url => url.searchParams.get('mode') === 'map');
  await initialize.getByRole('button', { name: 'Start library', exact: true }).click();
  const connect = page.getByRole('dialog', { name: 'Connect this discovery folder?' });
  await expect(connect).toContainText(path);
  await connect.getByRole('button', { name: 'Connect folder' }).click();
  await page
    .getByRole('dialog', { name: 'Find projects in this folder and its subfolders?' })
    .getByRole('button', { name: 'Cancel' })
    .click();
  const roots = await get(library + '/roots');
  expect(roots.roots[0].last_scan).toBeFalsy();
  await page.getByRole('link', { name: 'Browse the song shelf' }).click();
  await expect(reviewFolder).toHaveCount(0);
  await page.getByRole('button', { name: /Find songs in .*Ori Music Demo and subfolders/ }).click();
  await page
    .getByRole('dialog', { name: 'Find projects in this folder and its subfolders?' })
    .getByRole('button', { name: 'Scan folder and subfolders' })
    .click();
  const sheet = page.locator(`[data-library-sheet="${home.id}"]`);
  const modal = page.locator('#specialistSetupJourneyModal');
  const install = modal.getByRole('button', { name: 'Install', exact: true });
  if (testDownload) {
    await expect(install).toBeVisible({ timeout: 30000 });
    await expect(sheet).toHaveCount(0);
    await modal.locator('#specialistSetupJourneyClose').click();
    await expect(modal).toBeHidden();
    await expect(sheet).toHaveCount(0);
  } else {
    await expect(sheet).toContainText('Manager’s Map suggestions');
    await expect(sheet).toContainText('8 on the shelf');
    await expect(modal).toBeHidden();
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  await page.goto(home.route);
  await expect(page.locator('[data-shelf-count]')).toHaveText('8 songs · 0 song workspaces');
  await page.locator('[data-library-row-action]').first().waitFor();
  await page.screenshot({ path: join(evidence, 'shelf-before.png') });
  const counts = await get(library + '/projects?folder_sections=1&group=folder&page_size=25');
  expect(counts.groups.map((r: any) => [r.label, r.count])).toEqual([
    ['Albums', 6],
    ['Picker Songs', 2]
  ]);
  const batch = page.getByRole('button', { name: 'Set up song workspaces', exact: true });
  const setup = page.getByRole('button', { name: 'Set up workspace: Album-1', exact: true });
  await setup.click();
  if (testDownload) {
    await expect(install).toBeVisible({ timeout: 30000 });
    expect(new URL(page.url()).pathname).toBe(home.route);
    await modal.screenshot({ path: join(evidence, 'song-tools.png') });
    await modal.locator('#specialistSetupJourneyClose').click();
    await expect(modal).toBeHidden();
    expect(
      (await get('/api/plugins')).plugins.some((p: { name: string }) => p.name === 'reaper-plugin')
    ).toBe(false);
    await batch.click();
    await expect(install).toBeVisible();
    await expect(sheet).toHaveCount(0);
    await install.click();
    const enable = modal.getByRole('button', { name: 'Enable', exact: true });
    await enable.click({ timeout: 30000 });
    await modal
      .getByRole('button', { name: 'Continue to song selection' })
      .click({ timeout: 30000 });
    await expect(modal).toBeHidden();
    await expect(sheet.getByRole('button', { name: 'Select all eligible songs' })).toBeEnabled();
    expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(0);
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await setup.click();
  }
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(0);
  await setup.click();
  await sheet.getByRole('button', { name: /Put 1 on the map/ }).click();
  await sheet.getByRole('button', { name: 'Review assistant sharing', exact: true }).click();
  await sheet.getByRole('button', { name: 'Not now', exact: true }).click();
  expect((await get(library + '/staffing')).sharing.state).toBe('none');
  await sheet.screenshot({ path: join(evidence, 'review-one-song.png') });
  await sheet.getByRole('button', { name: 'Put on the map', exact: true }).click();
  await expect(sheet.locator('[data-sheet-result].is-complete')).toHaveCount(1, {
    timeout: 60_000
  });
  await page.reload();
  await expect(page.locator('[data-shelf-count]')).toHaveText('8 songs · 1 song workspace');
  await page.screenshot({ path: join(evidence, 'shelf-after.png') });
  await page.getByRole('button', { name: 'Open workspace: Album-1', exact: true }).click();
  await expect(page).not.toHaveURL(new RegExp(home.route + '$'));
  const linked = await get(
    library + '/projects?connection=connected&folder_sections=1&page_size=8'
  );
  expect(linked.rows[0].workspace_id).toBeTruthy();
  expect(linked.rows.map((r: any) => r.name)).toEqual(['Album-1']);
  await expect(page.locator('body')).toHaveAttribute(
    'data-workspace-id',
    linked.rows[0].workspace_id
  );
  await page.goto(home.route);
  await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open workspace: Album-1', exact: true })
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /Set up workspace:/ })).toHaveCount(0);
  // The Home offers a batch review, never an automatic fan-out on scan. Album-1
  // already has a workspace; Album-5 needs a file; Logic Sketch has no provider.
  await batch.click();
  const selectAll = sheet.getByRole('button', { name: 'Select all eligible songs' });
  await selectAll.click();
  await expect(sheet.getByRole('button', { name: 'Put 5 on the map', exact: true })).toBeEnabled();
  const chooseFile = () =>
    sheet
      .getByRole('radiogroup', { name: 'Project file for Album-5' })
      .getByRole('radio', { name: 'Song.rpp', exact: true })
      .check();
  await chooseFile();
  await sheet.getByRole('button', { name: 'Put 6 on the map', exact: true }).click();
  await expect(sheet).toContainText('1 already on the map');
  await expect(sheet).toContainText('1 library only');
  const albumsGroup = () =>
    sheet
      .getByRole('combobox')
      .filter({ has: page.locator('option').filter({ hasText: 'Create group: Albums' }) });
  const chooseAlbums = async () => {
    const option = albumsGroup().locator('option').filter({ hasText: 'Create group: Albums' });
    await albumsGroup().selectOption((await option.getAttribute('value')) as string);
  };
  await chooseAlbums();
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(1);
  await batch.click();
  await selectAll.click();
  await chooseFile();
  await sheet.getByRole('button', { name: 'Put 6 on the map', exact: true }).click();
  await chooseAlbums();
  await sheet.getByRole('button', { name: 'Review assistant sharing', exact: true }).click();
  await sheet.getByRole('button', { name: 'Allow sharing for this Home', exact: true }).click();
  await expect(sheet.locator('[data-sheet-staffing-choice="staff"]')).toBeChecked();
  const approved = await get(library + '/staffing');
  expect(approved.plan).toBe('create');
  expect(approved.sharing.hired).not.toBe(true);
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(1);
  await sheet
    .getByRole('button', { name: 'Put on the map and add the assistant', exact: true })
    .click();
  await expect(sheet.locator('[data-sheet-result].is-complete')).toHaveCount(6, {
    timeout: 60_000
  });
  await page.reload();
  await expect(page.locator('[data-shelf-count]')).toHaveText('8 songs · 7 song workspaces');
  const after = await get(
    library + '/projects?connection=connected&folder_sections=1&page_size=25'
  );
  expect(after.rows.find((r: any) => r.name === 'Album-1').workspace_id).toBe(
    linked.rows[0].workspace_id
  );
  const parentOf = async (name: string) =>
    (await get('/api/workspaces/' + after.rows.find((r: any) => r.name === name).workspace_id))
      .parent_id;
  const albumsID = await parentOf('Album-2');
  expect((await get('/api/workspaces/' + albumsID)).parent_id).toBe(home.id);
  expect(await parentOf('Album-1')).toBe(home.id);
  expect(await parentOf('Album-5')).toBe(albumsID);
  await batch.click();
  const move = sheet.getByRole('button', { name: 'Review moving 1 into Albums' });
  await move.click();
  await sheet.getByRole('button', { name: 'Cancel move' }).click();
  expect(await parentOf('Album-1')).toBe(home.id);
  await move.click();
  await sheet.getByRole('button', { name: 'Confirm move' }).click();
  await expect.poll(() => parentOf('Album-1')).toBe(albumsID);
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  const shared = (await get(library + '/staffing')).sharing;
  expect(shared.hired).toBe(true);
  for (const song of after.rows) {
    const roster = await get(`${library}/projects/${song.id}/staffing`);
    if (song.name === 'Album-1') expect(roster.filled).toBe(false);
    else {
      expect(roster.shared).toBe(true);
      expect(roster.agent_name).toBe(shared.agent_name);
    }
  }
  await page.getByRole('link', { name: 'Map', exact: true }).click();
  // A collapsed group can hide its songs. Assert canonical membership, not
  // seven top-level markers when some of the workspaces are nested.
  for (const song of after.rows) {
    const parent = await parentOf(song.name);
    expect(parent).toBe(song.folder_section?.label === 'Albums' ? albumsID : home.id);
    if (parent === home.id)
      await expect(
        page.locator(`.ws-map-tile[data-ws-id="${song.workspace_id}"]`).first()
      ).toBeAttached();
  }
  await page.screenshot({ path: join(evidence, 'batch-map.png') });
  // A second recognized folder goes to this existing Home by root review
  // only. Its workspace and manager stay put; none of its songs are listed.
  const other = await intake('Second Manager', join(root, 'second', 'Ori Music Demo'));
  const reviewAdd = await post(other.base + '/music-home/review');
  expect(reviewAdd.action).toBe('Add folder to existing Home');
  await post(other.base + '/music-home/confirm', { review_token: reviewAdd.token });
  expect((await get(`/api/workspaces/${other.id}/assistant-program`)).is_station).not.toBe(true);
  const savedOther = JSON.parse(
    readFileSync(
      join(root, 'workspace-staging', other.route.split('/').pop()!, 'workspace.json'),
      'utf8'
    )
  );
  expect(savedOther.id).toBe(other.id);
  expect(savedOther.parent_id || '').toBe('');
  expect(savedOther.shared_data.entry_agent_name).toBe('Second Manager');
  const added = (await get(library + '/roots')).roots.find(
    (r: any) => r.path === join(root, 'second', 'Ori Music Demo')
  );
  expect(added).toBeTruthy();
  expect(added.last_scan).toBeFalsy();
  expect((await get(library + '/summary')).kept).toBe(8);
  expect(manifest(path)).toEqual(before);
});
