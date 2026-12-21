import { expect, test, type APIResponse } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, mkdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { exerciseBase } from './helpers/music-base-experience';
import {
  music016StudioQuestions,
  reviewedFolderSources,
  reviewedFolderVersions
} from './helpers/reviewed-folder-packages';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  openSongsList,
  songsButton as orisSongsButton,
  songsTab
} from './helpers/music-home-songs';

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

test('review the same workspace, then set up one song or the eligible songs together', async ({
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
    // Remove that fixture so the card's one press installs Ori's reviewed
    // REAPER release itself (base-hires-assistant).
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
  // The report draws the invitation. Only the final review approves setup.
  const card = page
    .locator(`article.folder-agent-card--report[data-workspace-id="${home.id}"]:visible`)
    .last();
  const press = card.getByRole('button', { name: 'Set up Base', exact: true });
  if (!(await card.isVisible())) {
    const close = page.getByRole('button', { name: 'Close personal assistant', exact: true });
    if (await close.isVisible()) await close.click();
    await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
  }
  const journey = process.env.ORI_HOME_FIRST_EXPERIENCE;
  if (journey) {
    expect(['manual', 'details']).toContain(journey);
    expect(testDownload).toBe(false);
    await exerciseBase({ page, request, home, card, details: journey === 'details', path });
    expect((await get(ticketURL)).state_history).toEqual(history);
    const kept = await get(notes + '/' + note.id);
    expect(kept.content ?? kept.note?.content).toContain('original drum');
    expect(manifest(path)).toEqual(before);
    return;
  }
  await page.setViewportSize({ width: 1440, height: 1200 });
  const invitation = card.getByRole('button', { name: 'Review setup', exact: true });
  const reviewPlugins = card.getByRole('button', { name: 'Review plugins', exact: true });
  await expect(invitation).toBeVisible({ timeout: 30_000 });
  await expect(card.locator('.home-experience-intro img')).toHaveJSProperty('naturalWidth', 1100);
  await expect(press).toHaveCount(0);
  await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await card.screenshot({ path: join(evidence, 'invitation.png') });
  await invitation.click();
  // The reviewed Music floor includes the plain song team for Logic projects.
  const stagedMusic = join(root, 'plugin-source', 'music-project-management');
  const plainTeam = existsSync(stagedMusic)
    ? (
        JSON.parse(readFileSync(join(stagedMusic, '.ori-plugin', 'plugin.json'), 'utf8'))
          .blueprints || []
      ).some((blueprint: { id: string }) => blueprint.id === 'plain-song')
    : true;
  const picture = card.locator('figure[data-place="base"]');
  const assistantRow = card.locator('.music-setup-mate');
  const hire = card.locator('.music-setup-mate__switch');
  await expect(picture).toContainText('Hired with the Base');
  await expect(card).toContainText('Demo Manager keeps its name, face, model and conversations');
  await expect(assistantRow).toContainText(
    plainTeam
      ? 'Turn either off any time in Team and settings'
      : 'Turn that off any time in Team and settings'
  );
  await hire.uncheck();
  await expect(picture).not.toContainText('Hired with the Base');
  await expect(assistantRow).toContainText('Nothing is approved and nobody is hired');
  await reviewPlugins.click();
  await expect(card.locator('[data-step="assistant"]')).toHaveCount(0);
  await card.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(hire).not.toBeChecked();
  await hire.check();
  await card.screenshot({ path: join(evidence, 'review-team.png') });
  await reviewPlugins.click();
  await expect(press).toBeVisible();
  await expect(card).toContainText('List the songs in Ori Music Demo');
  await expect(card).toContainText('Your manager leads the Base');
  await expect(card.locator('[data-step="hire"]')).toHaveCount(0);
  await expect(card.locator('[data-step="assistant"]').first()).toContainText(
    'Hire REAPER Assistant'
  );
  await expect(card.locator('[data-step="assistant"]')).toHaveCount(plainTeam ? 2 : 1);
  if (plainTeam)
    await expect(card.locator('[data-step="assistant"]').nth(1)).toContainText(
      'Hire Song Assistant'
    );
  const plugin = async (name = 'music-project-management') =>
    (await get('/api/plugins')).plugins.find((p: { name: string }) => p.name === name);
  if (testDownload) {
    await expect(card.getByRole('heading', { name: 'Ori will install 2 plugins' })).toBeVisible();
    const reviews = card.locator('.music-plugin-row');
    await expect(reviews).toHaveCount(2);
    await expect(reviews.first().locator('summary').first()).toContainText(
      'Music Project Management'
    );
    await expect(reviews.last().locator('summary').first()).toContainText('Ori REAPER Plugin');
    // New releases may need to start expanded until their access is reviewed.
    const versions = await card
      .locator('[data-step="plugin"] .music-setup-chip, [data-step="tools"] .music-setup-chip')
      .allTextContents();
    expect(versions).toHaveLength(2);
    if (
      ['0.16.0', '0.16.1', '0.17.0'].includes(versions[0]) &&
      ['0.14.0', '0.14.1', '0.14.2', '0.15.0'].includes(versions[1])
    ) {
      for (const row of await reviews.all()) {
        const warning = row.locator('.plugin-trust-warning');
        if (await warning.count()) await expect(warning.first()).toBeVisible();
        else await expect(row).not.toHaveAttribute('open', '');
      }
      await expect(card.locator('.music-setup-compatible')).toHaveText(
        'Requires Ori Agent 0.0.145 or later'
      );
    }
    for (const [index, review] of (await reviews.all()).entries()) {
      const icon = review.locator('summary > .plugin-identity-icon');
      await expect(icon).toHaveAttribute('aria-hidden', 'true');
      const iconVersions = index === 0 ? ['0.16.1', '0.17.0'] : ['0.14.2', '0.15.0'];
      if (iconVersions.includes(versions[index])) {
        await expect(icon.locator('img')).toHaveAttribute('alt', '');
        await expect(icon.locator('img')).toHaveJSProperty('naturalWidth', 64);
      } else if (['0.16.0', '0.14.0', '0.14.1'].includes(versions[index])) {
        await expect(icon.locator('svg')).toBeVisible();
      }
    }
    await expect(card.locator('[data-step="plugin"]')).toBeHidden();
    await card.screenshot({ path: join(evidence, 'review-plugin-summary.png') });
    for (const [index, review] of (await reviews.all()).entries()) {
      if (!(await review.evaluate(row => row.hasAttribute('open'))))
        await review.locator('summary').first().click();
      await review.screenshot({
        path: join(evidence, index ? 'review-tools.png' : 'review-music.png')
      });
    }
    await expect(card.getByText('Example song', { exact: true })).toBeVisible();
    await expect(card.locator('.music-preview-song')).toBeVisible();
    await expect(card.locator('.music-preview-access')).toContainText('Tags & groups');
    await expect(card.locator('.plugin-trust-report').first()).toBeVisible();
    await card.getByText('All setup steps', { exact: true }).click();
    await expect(card.locator('[data-step="plugin"]')).toBeVisible();
    await expect(card.locator('[data-step="tools"]')).toContainText('Install Ori REAPER Plugin');
    const tools = card.locator('[data-base-setup-tools="install"]');
    await expect(tools).toContainText('not an audio plug-in');
    await expect(tools).toContainText('Mac with Apple silicon');
    await expect(tools.locator('.plugin-trust-report')).toBeVisible();
    await card.screenshot({ path: join(evidence, 'review-plugin.png') });
  }
  await card.screenshot({ path: join(evidence, 'review-home.png') });
  await card.getByRole('button', { name: 'Not now', exact: true }).click();
  expect((await get(program)).is_station).not.toBe(true);
  if (testDownload) {
    expect(await plugin()).toBeUndefined();
    expect(await plugin('reaper-plugin')).toBeUndefined();
  }
  await card.getByRole('button', { name: 'Review Base setup', exact: true }).click();
  await invitation.click({ timeout: 30_000 });
  await reviewPlugins.click();
  // Bind the install to this final review, since declining discarded the first one.
  let reviewedMusic: { version: string; source: string } | undefined;
  let reviewedIcons: string[] = [];
  if (testDownload) {
    reviewedIcons = await card
      .locator('.music-plugin-row > summary > .plugin-identity-icon')
      .evaluateAll(slots => slots.map(slot => slot.querySelector('img')?.src || ''));
    expect(reviewedIcons).toHaveLength(2);
    await card.getByText('All setup steps', { exact: true }).click();
    const version = await card.locator('[data-step="plugin"] .music-setup-chip').innerText();
    const revision = card.getByText(
      /^Reviewed source: https:\/\/github\.com\/johnjallday\/music-project-management#/
    );
    const music = card.locator('.music-plugin-row').first();
    if (!(await music.evaluate(row => row.hasAttribute('open'))))
      await music.locator('summary').first().click();
    await music.getByText('About this plugin', { exact: true }).click();
    await expect(revision).toBeVisible();
    const source = (await revision.textContent())!.replace('Reviewed source: ', '');
    expect(source).toMatch(
      /^https:\/\/github\.com\/johnjallday\/music-project-management#sha=[0-9a-f]{40}$/
    );
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(
      version.localeCompare(reviewedFolderVersions.music, 'en', { numeric: true })
    ).toBeGreaterThanOrEqual(0);
    if (version === reviewedFolderVersions.music) expect(source).toBe(reviewedFolderSources.music);
    reviewedMusic = { version, source };
  }
  // One press: install when needed, convert, give the manager the lead, start
  // the list, connect the folder and list its songs.
  const confirmed = page.waitForResponse(r => r.url().endsWith('/music-home/confirm'));
  await press.click();
  const response = await confirmed;
  expect(response.ok()).toBe(true);
  const digest = response.request().postDataJSON().plan_digest;
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  const overviewRoute = `${home.route}?mode=details`;
  const mapRoute = `${home.route}?mode=map`;
  // The confirmation navigates immediately. Chromium may release the old
  // document's response body; assert the actual destination and the API replay.
  await expect(page).toHaveURL(url => url.pathname + url.search === overviewRoute, {
    timeout: 90_000
  });
  // A repeated press installs, hires, connects and lists nothing again.
  expect((await post(home.base + '/music-home/confirm', { plan_digest: digest })).route).toBe(
    overviewRoute
  );
  await expect(page.locator('.ws-cmd-overview.home-experience')).toBeVisible();
  await expect(page.locator('.ws-cmd-overview.home-experience')).toContainText('Demo Manager');
  await page.screenshot({ path: join(evidence, 'overview.png') });
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', home.id);
  expect((await get(program)).is_station).toBe(true);
  const installedMusic = await plugin();
  expect(installedMusic.enabled).toBe(true);
  if (reviewedMusic) {
    expect(installedMusic).toMatchObject(reviewedMusic);
    const installed = [installedMusic, await plugin('reaper-plugin')];
    expect(installed.map(p => (p.icon_png ? `data:image/png;base64,${p.icon_png}` : ''))).toEqual(
      reviewedIcons
    );
    const studio = await get(`${program}/profile`);
    expect(studio.profile).toBeNull();
    expect(studio.templates.consented ?? false).toBe(false);
    expect(studio.studio_questions.main_daw).toBeTruthy();
    if (['0.16.0', '0.16.1', '0.17.0'].includes(reviewedMusic.version)) {
      expect(studio.studio_questions).toEqual(music016StudioQuestions);
    }
    console.log('Installed Music', installedMusic.version, installedMusic.source);
  }
  expect(
    (await get(`${notes}/${note.id}`)).content ?? (await get(`${notes}/${note.id}`)).note?.content
  ).toContain('original drum');
  expect((await get(ticketURL)).state_history).toEqual(history);
  // One manager: Demo Manager holds the lead role; no Portfolio Manager.
  const roster = (await get(`/api/workspaces/${home.id}/roles`)).roles;
  const lead = roster.roles.find((r: { primary: boolean }) => r.primary);
  expect([lead.state, lead.source, lead.agent?.name]).toEqual([
    'filled',
    'equipped',
    'Demo Manager'
  ]);
  expect(roster.unassigned).toEqual([]);
  expect(JSON.stringify(await get('/api/agents'))).not.toContain('Portfolio Manager');
  // The songs' tools are in place and the Base has its assistant, approved
  // for exactly its team and hired before any song is on the map.
  expect((await plugin('reaper-plugin'))?.enabled).toBe(true);
  const hired = (await get(library + '/staffing')).sharing;
  expect([hired.state, hired.hired, hired.agent_name]).toEqual(['on', true, 'REAPER Assistant']);
  const listed = await get(library + '/roots');
  // The Base's own team's Song Assistant, hired by the same press with its
  // own switch, and said to read nothing.
  if (plainTeam)
    expect(
      (listed.more_sharing || []).map((s: any) => [s.state, s.hired, s.agent_name, s.reads_nothing])
    ).toEqual([['on', true, 'Song Assistant', true]]);
  else expect(listed.more_sharing ?? null).toBeNull();
  expect(listed.initialized).toBe(true);
  expect(listed.roots.map((r: { path: string }) => r.path)).toEqual([path]);
  expect(listed.roots[0].last_scan.include_subfolders).toBe(true);
  expect(['complete', 'partial']).toContain(listed.roots[0].last_scan.status);
  // The old manager's tools no longer reach the folder: the workspace holds no
  // link to it; the Base reaches it only as its connected song folder.
  expect(
    JSON.stringify((await get(`/api/workspaces/${home.id}`)).directory_references ?? [])
  ).not.toContain(path);
  const map = page.locator('[data-cmd-view-mode="map"]').first();
  await map.click();
  await expect(map).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(url => url.searchParams.get('mode') === 'map');
  const folderCard = page.locator('#musicHomeMapFolder');
  const step = (name: string) => folderCard.getByRole('button', { name, exact: true });
  // The Home has one song list, the Songs dialog, and one Songs entry on its
  // bar: the reviewed package's own Songs tab, whose Manage songs button opens
  // the dialog. Ori draws no Songs button of its own beside that tab. The
  // dialog says how many songs are on the map and holds the one button that
  // sets several up together.
  const songsButton = orisSongsButton(page);
  const dialog = page.locator('#projectLibraryDialog');
  const onTheMap = dialog.locator('#projectLibrarySetupLine');
  // The dialog's one door (songs-on-the-map): the count line's button.
  const batch = dialog.getByRole('button', { name: 'Put all on the map', exact: true });
  // The Map shows the set-up's result from the server: the same after a
  // reload, nothing left to press.
  await expect(folderCard).toContainText('8 songs found');
  await expect(step('Find songs')).toBeHidden();
  await page.reload();
  await expect(folderCard).toContainText('8 songs found');
  // The Home's plain address is the ordinary Home page: no page of Ori's lists
  // the songs a second time, and Ori has no Songs button of its own here.
  // It opens as every Music Production Home does; an old shelf address is the
  // same page. The set-up's card belongs to the Map.
  for (const address of [home.route, home.route + '?shelf=workspaces']) {
    const summary = page.waitForResponse(r => r.url().endsWith('/library/summary'));
    await page.goto(address);
    await summary;
    await expect(page.locator('body')).toHaveAttribute('data-song-setup-home', '1');
    await expect(page.locator('[data-assistant-program-entry]')).toHaveText('Team and settings');
    await expect(page.locator('.music-home-shelf')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /song shelf/i })).toHaveCount(0);
    await expect(songsButton).toHaveCount(0);
    await expect(folderCard).toBeHidden();
  }
  await page.locator('[data-cmd-view-mode="map"]').click();
  await expect(folderCard).toContainText('8 songs found');
  await expect(folderCard).toContainText(path);
  // The results are in Songs: the package's tab is the Home's one Songs entry,
  // so no button of Ori's appears now that there is a list, and the card opens
  // the dialog over the Map. Opening it finishes the set-up's card.
  await expect(songsTab(page)).toHaveText('Songs');
  await expect(songsButton).toHaveCount(0);
  // The Base's lead asks once to learn the songs (lead-asks-to-learn), with
  // the switch's words and the song nothing installed reads. Not now records
  // no consent and reads nothing; the card then ends as before.
  const ask = folderCard.locator('[data-folder-ask]');
  await expect(ask).toContainText('Want me to learn the 7 songs?');
  await expect(ask).toContainText('Nothing is changed, and audio is not opened.');
  await expect(ask).toContainText("1 Logic Pro song can't be read this way.");
  await folderCard.screenshot({ path: join(evidence, 'songs-found.png') });
  await ask.getByRole('button', { name: 'Not now', exact: true }).click();
  await expect(ask).toBeHidden();
  const answered = await get(library + '/summary');
  expect([answered.fill_question, answered.fill, answered.fill_offer?.rows]).toEqual([
    undefined,
    undefined,
    7
  ]);
  await step('Open Songs').click();
  await expect(dialog).toBeVisible();
  await expect(folderCard).toBeHidden();
  await expect(onTheMap).toContainText('0 of 8 on the map.');
  for (const old of ['Connect all selected', 'Review selected projects', 'Set up song workspaces'])
    await expect(dialog.getByRole('button', { name: old, exact: true })).toHaveCount(0);
  await batch.click();
  const sheet = page.locator(`[data-library-sheet="${home.id}"]`);
  const modal = page.locator('#specialistSetupJourneyModal');
  // The press put the songs' tools in place, so the first press here opens
  // the one review on every song not on the map yet, drawn as on the Map,
  // with no tools review before it; the Base's assistant joins them.
  // With the plain team Logic Sketch goes too, and its line says the Song
  // Assistant joins it while the REAPER Assistant joins the REAPER songs.
  await expect(sheet).toContainText(
    plainTeam ? 'Put 8 songs on the map' : 'Put 7 songs on the map'
  );
  await expect(sheet.locator('[data-map-district="Albums"]')).toContainText(
    plainTeam ? '6 · new group' : '5 · new group'
  );
  await expect(sheet.locator('[data-map-district="Picker Songs"]')).toContainText('2 · new group');
  if (plainTeam) {
    await expect(sheet).not.toContainText('no app on this Base opens it');
    await expect(sheet.locator('[data-sheet-other-team="joins"]')).toContainText(
      'Song Assistant joins this song'
    );
  } else await expect(sheet).toContainText('Logic Sketch (no app on this Base opens it)');
  await expect(sheet).toContainText('REAPER Assistant joins these 7');
  await expect(modal).toBeHidden();
  await sheet.screenshot({ path: join(evidence, 'review-seven.png') });
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(onTheMap).toContainText('0 of 8 on the map.');
  await dialog.locator('[data-library-row-action]').first().waitFor();
  await page.screenshot({ path: join(evidence, 'songs-before.png') });
  const counts = await get(library + '/projects?folder_sections=1&group=folder&page_size=25');
  expect(counts.groups.map((r: any) => [r.label, r.count])).toEqual([
    ['Albums', 6],
    ['Picker Songs', 2]
  ]);
  const setup = dialog.getByRole('button', { name: 'Put on the map: Album-1', exact: true });
  await setup.click();
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(0);
  await setup.click();
  // One song from its row: a lone song makes no new group. The Base has its
  // assistant; switched off, this one song gets none and the Base keeps it.
  await expect(sheet).toContainText('Put Album-1 on the map');
  await expect(sheet.locator('[data-map-district]')).toHaveCount(0);
  await expect(sheet).toContainText('REAPER Assistant joins this song');
  await sheet.locator('[data-sheet-staff]').uncheck();
  await expect(sheet).toContainText('No REAPER Assistant on this song');
  await sheet.screenshot({ path: join(evidence, 'review-one-song.png') });
  await sheet.getByRole('button', { name: 'Put on the map', exact: true }).click();
  await expect(sheet.locator('[data-sheet-result].is-complete')).toHaveCount(1, {
    timeout: 60_000
  });
  expect((await get(library + '/staffing')).sharing.state).toBe('on');
  await page.reload();
  await openSongsList(page);
  await expect(songsButton).toHaveCount(0);
  await expect(onTheMap).toContainText('1 of 8 on the map.');
  await page.screenshot({ path: join(evidence, 'songs-after.png') });
  const linked = await get(
    library + '/projects?connection=connected&folder_sections=1&page_size=8'
  );
  expect(linked.rows[0].workspace_id).toBeTruthy();
  expect(linked.rows.map((r: any) => r.name)).toEqual(['Album-1']);
  // A set-up song's button opens it in its app, as on every Home. Its
  // workspace is on the Map. The songs that have a workspace are a choice of
  // the dialog's own filter, not another page.
  const openAlbum1 = dialog.getByRole('button', { name: /^Open in .+: Album-1$/ });
  await expect(openAlbum1).toBeVisible();
  await dialog.locator('.project-library-filters > summary').click();
  await dialog.locator('#projectLibraryConnection').selectOption('connected');
  await dialog.getByRole('button', { name: 'Apply filters', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /^Put on the map: / })).toHaveCount(0);
  await expect(openAlbum1).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await expect(setup).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: /^Put on the map: / }).first()).toBeVisible();
  // Logic Sketch's row says why in place of the button; with the plain team
  // it has the button like every other song.
  if (plainTeam) {
    await expect(dialog).not.toContainText('No app on this Base opens it');
    await expect(
      dialog.getByRole('button', { name: 'Put on the map: Logic Sketch', exact: true })
    ).toBeVisible();
  } else await expect(dialog).toContainText('No app on this Base opens it');
  await dialog.locator('#projectLibraryDialogClose').click();
  // The list was opened from the Songs tab, so the Map is one press away.
  await page.locator('[data-cmd-view-mode="map"]').click();
  await expect(
    page.locator(`.ws-map-tile[data-ws-id="${linked.rows[0].workspace_id}"]`).first()
  ).toBeAttached();
  await openSongsList(page);
  // The Home offers one review, never an automatic fan-out on scan. Album-1
  // already has a workspace; Album-5 has two project files and asks for no
  // choice (the review takes the newest); Logic Sketch has no provider, or,
  // with the plain team, goes too with the Song Assistant.
  await batch.click();
  const left = plainTeam ? 7 : 6;
  const putSix = sheet.getByRole('button', { name: `Put ${left} on the map`, exact: true });
  const pickerSwitch = sheet.getByRole('switch', { name: /^Picker Songs: / });
  const reviewSix = async () => {
    await expect(sheet).toContainText(`Put ${left} songs on the map`);
    await expect(putSix).toBeEnabled();
    await expect(sheet.getByRole('radiogroup', { name: /^Project file for / })).toHaveCount(0);
    if (plainTeam) {
      await expect(sheet).not.toContainText('no app on this Base opens it');
      await expect(sheet.locator('[data-sheet-other-team="joins"]')).toContainText(
        'Song Assistant joins this song'
      );
    } else await expect(sheet).toContainText('Logic Sketch (no app on this Base opens it)');
    // Grouped by folder from the start: Albums (4, or 5 with Logic Sketch)
    // and Picker Songs (2).
    await expect(sheet.locator('[data-map-district="Albums"]')).toContainText(
      `${plainTeam ? 5 : 4} · new group`
    );
    await expect(sheet.locator('[data-map-district="Picker Songs"]')).toBeVisible();
    // Switch Picker Songs off: its songs sit directly in the Base.
    await pickerSwitch.uncheck();
    await expect(sheet.locator('[data-map-district="Picker Songs"]')).toHaveCount(0);
    await expect(sheet).toContainText('REAPER Assistant joins these 6');
  };
  await reviewSix();
  // Flipping both ways changes nothing until the press.
  await sheet.getByRole('button', { name: /^All directly in / }).click();
  await expect(sheet.locator('[data-map-district]')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Grouped by folder', exact: true }).click();
  await expect(sheet.locator('[data-map-district]')).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await get(library + '/projects?connection=connected&page_size=1')).total).toBe(1);
  const untouched = await get(library + '/staffing');
  expect([untouched.plan, untouched.sharing.state, untouched.agent_name]).toEqual([
    'join',
    'on',
    'REAPER Assistant'
  ]);
  await batch.click();
  await reviewSix();
  await sheet.screenshot({ path: join(evidence, 'review-six.png') });
  // One press: the six workspaces, each joined by the one REAPER Assistant the
  // Base hired at set-up; no second assistant is made. With the plain team
  // Logic Sketch's workspace is the seventh, joined by the Song Assistant.
  await putSix.click();
  await expect(sheet.locator('[data-sheet-result].is-complete')).toHaveCount(left, {
    timeout: 60_000
  });
  await page.reload();
  await openSongsList(page);
  await expect(onTheMap).toContainText(plainTeam ? 'All 8 on the map.' : '7 of 8 on the map.');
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
  // Only Logic Sketch is left, which no app on this Base opens: the count
  // line's button reviews assistants and opens the list, where a song already
  // on the map can move into its folder's group.
  const reviewAssistants = dialog.locator('#projectLibrarySetupStart');
  await expect(reviewAssistants).toHaveText('Review workspace assistants');
  await reviewAssistants.click();
  await expect(sheet).toContainText('Choose songs to put on the map');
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
      // Each song has its own team's assistant.
      expect(roster.agent_name).toBe(
        song.name === 'Logic Sketch' ? 'Song Assistant' : shared.agent_name
      );
    }
  }
  await dialog.locator('#projectLibraryDialogClose').click();
  await page.goto(mapRoute);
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
  expect(reviewAdd.action).toBe('Add folder to existing Base');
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
