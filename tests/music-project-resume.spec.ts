import { expect, test, type APIResponse } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { seedRecentLibrary } from './helpers/music-recent-fixture';
import { recentManagerChat } from './helpers/music-recent-chat';
import { installLocalCdn } from './helpers/offline-cdn';

// Installed-candidate acceptance. Request, scripted chat and browser cases
// are independent evidence; none actually opens a DAW.
//   scripts/reaper-demo.sh test --suite resume --reaper-source ... --music-source ...
const enabled = process.env.ORI_MUSIC_RESUME_ACCEPTANCE === '1';
const order = process.env.ORI_MUSIC_REAPER_INSTALL_ORDER;
const musicID = 'music-project-management';
const reaperID = 'reaper-plugin';
const groups = '/api/workspaces/group-templates';
const quest = '/api/setup-quests/reaper-plugin/reaper_setup';
const proposed = 'Music Production';
test.skip(!enabled, 'requires the isolated resume harness and both candidates');

async function json(response: APIResponse) {
  expect(response.ok(), `${response.status()} ${response.url()}`).toBe(true);
  return response.json();
}

// Each install order starts with an empty owner. Create the Home through a
// different real review, then show that neither path renames an existing Home.
test('the installed pair proposes the new name and reuses the same renamed Home', async ({
  request
}) => {
  const first = JSON.parse(readFileSync(process.env.ORI_MUSIC_REAPER_FIRST_SNAPSHOT!, 'utf8'));
  const final = JSON.parse(readFileSync(process.env.ORI_MUSIC_REAPER_FINAL_SNAPSHOT!, 'utf8'));
  expect(['music-first', 'reaper-first']).toContain(order);
  const firstID = order === 'music-first' ? musicID : reaperID;
  expect(first.plugins.plugins.map((p: { name: string }) => p.name)).toEqual([firstID]);
  expect(first.workspaces.folders || []).toEqual([]);
  expect(final.workspaces.folders || []).toEqual([]);
  const { plugins } = await json(await request.get('/api/plugins'));
  expect(plugins).toHaveLength(2);
  for (const id of [musicID, reaperID]) {
    const source = join(process.env.ORI_MUSIC_REAPER_SANDBOX!, 'plugin-source', id);
    const manifest = JSON.parse(readFileSync(join(source, '.ori-plugin', 'plugin.json'), 'utf8'));
    const installed = plugins.find((p: { name: string }) => p.name === id);
    expect(installed).toMatchObject({ version: manifest.version, enabled: true });
    expect(realpathSync(installed.source)).toBe(realpathSync(source));
  }
  const song = final.project_templates.templates.find(
    (t: { id: string }) => t.id === 'plugin:reaper-plugin:reaper-song'
  );
  expect(song).toMatchObject({
    readiness: { state: 'ready' },
    group_requirement: { policy: 'required', default_home_name: proposed },
    assistant_project: {
      home: { provider_plugin_id: musicID, program_id: 'music-producer-assistant' }
    }
  });
  const catalog = async () => {
    const { group_templates } = await json(await request.get(groups));
    const entries = group_templates.filter(
      (g: { provider?: { plugin_id: string } }) => g.provider?.plugin_id === musicID
    );
    expect(entries).toHaveLength(1);
    return entries[0];
  };
  const group = await catalog();
  expect(group).toMatchObject({
    proposed_group_name: proposed,
    availability: { state: 'creatable' }
  });
  const step = (j: {
    steps: Array<{
      kind: string;
      preparation?: { exists: boolean; name: string; group_id?: string };
    }>;
  }) => j.steps.find(s => s.kind === 'project_connect')?.preparation;
  const list = async () => (await json(await request.get('/api/workspaces'))).folders || [];
  expect(await list()).toEqual([]);
  await json(await request.post('/api/onboarding/skip'));
  const songHomeReview = async () =>
    (
      await json(
        await request.post('/api/workspaces/group-requirement/home/review', {
          data: { template_id: song.id }
        })
      )
    ).group_requirement_review;
  expect(await songHomeReview()).toMatchObject({
    state: 'ready_grouped',
    home_will_be_created: true,
    home_name: proposed
  });
  expect(await list()).toHaveLength(0);
  let homeID: string;
  if (order === 'music-first') {
    const input = {
      group_template_id: group.id,
      revision: group.revision,
      name: group.proposed_group_name
    };
    const { group_template_review: review } = await json(
      await request.post(`${groups}/review`, { data: input })
    );
    expect(review).toMatchObject({ reuse: false, home_name: proposed });
    const { group_template: created } = await json(
      await request.post(`${groups}/commit`, {
        data: { ...input, group_review_token: review.review_token, idempotency_key: randomUUID() }
      })
    );
    homeID = created.home_workspace_id;
  } else {
    const { setup_journey: start } = await json(await request.get(quest));
    const { setup_journey: opened } = await json(
      await request.post(`${quest}/open`, {
        data: { if_revision: start.state_revision, idempotency_key: randomUUID() }
      })
    );
    expect(step(opened)).toMatchObject({ exists: false, name: proposed });
    const actions = `${quest}/runs/${encodeURIComponent(opened.run_id)}/actions`;
    const input = { name: step(opened)!.name };
    const review = await json(
      await request.post(`${actions}/review_create_group`, {
        data: { input, if_revision: opened.state_revision, idempotency_key: randomUUID() }
      })
    );
    expect(review.review.group).toMatchObject({ name: proposed, exists: false });
    const result = await json(
      await request.post(`${actions}/create_group`, {
        data: {
          input,
          if_revision: review.setup_journey.state_revision,
          idempotency_key: randomUUID(),
          review_token: review.review.token
        }
      })
    );
    homeID = step(result.setup_journey)!.group_id!;
  }
  expect(homeID).toBeTruthy();
  expect(await list()).toEqual([
    expect.objectContaining({ id: homeID, name: proposed, kind: 'group' })
  ]);
  const renamed = 'Fixture Mix Room';
  await json(await request.post(`/api/workspaces/${homeID}/rename`, { data: { name: renamed } }));
  const reused = await catalog();
  expect(reused).toMatchObject({
    id: group.id,
    home: { workspace_id: homeID, name: renamed },
    availability: { state: 'reusable' }
  });
  const { group_template_review: review } = await json(
    await request.post(`${groups}/review`, {
      data: { group_template_id: group.id, revision: reused.revision, name: proposed }
    })
  );
  expect(review).toMatchObject({ reuse: true, home_workspace_id: homeID, home_name: renamed });
  expect(await songHomeReview()).toMatchObject({
    state: 'ready_grouped',
    home_workspace_id: homeID,
    home_name: renamed
  });
  expect(await list()).toHaveLength(1);
});

test('local owner refresh compares only exact library locations and Forget works offline', async ({
  request
}) => {
  const { check, post, ini, list, api } = await seedRecentLibrary(request);
  let v = await check('view');
  const display = { name: 'REAPER', format: 'reaper', recent_panel_id: 'reaper-recent-projects' };
  expect(v.project_app).toEqual(display);
  expect(v.source).toBe('REAPER’s last-written Recent Projects list');
  for (const route of ['/resume', '/projects?folder_sections=1']) {
    expect((await json(await request.get(api + route))).project_app).toEqual(display);
  }
  // Presentation is not a selector. The live generic route rejects even the
  // right application's name when submitted by a client; no desktop request.
  const chooser = await request.post(`${api}/projects/EP/open-in-app`, {
    headers: { Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin },
    data: { workspace_id: 'finder-child', app: display.name }
  });
  expect(chooser.status()).toBe(400);
  expect(v).toMatchObject({
    enabled: false,
    available: true,
    shared: false,
    state: 'unknown',
    rows: []
  });
  expect((await post('refresh', v.epoch)).status()).toBe(409);
  const before = await json(await request.get(`${api}/projects`));
  list();
  v = await check('allow', v.epoch);
  const granted = v.epoch;
  expect(v).toMatchObject({ enabled: true, shared: false, state: 'unknown', rows: [] });
  v = await check('refresh', granted);
  expect(v.state).toBe('matches');
  expect(v.rows.map((r: { id: string }) => r.id)).toEqual(['EP', 'First Light', 'Coda']);
  expect(v.rows[0]).toMatchObject({
    name: 'Night Drive',
    recap: 'Compare the two vocal takes',
    next_action: 'Comp the bridge.',
    workspace_id: 'finder-child'
  });
  const checked = v.last_checked;
  ini('[reaper]\n[Recent]\n');
  v = await check('refresh', granted);
  expect(v).toMatchObject({ state: 'stale', reason: 'incomplete', last_checked: checked });
  expect(v.rows).toHaveLength(3);
  ini('[reaper]\nnumrecent=0\n[Recent]\nrecent01=/Unlisted/stale.rpp\n');
  v = await check('refresh', granted);
  expect(v).toMatchObject({ state: 'no_match', rows: [] });
  list();
  v = await check('refresh', granted);
  v = await check('share', v.epoch);
  expect(v.shared).toBe(true);
  await json(await request.post('/api/plugins/reaper-plugin/disable'));
  v = await check('view');
  expect(v).toMatchObject({ available: false, state: 'stale', reason: 'provider_unavailable' });
  expect(v.rows).toHaveLength(3);
  v = await check('forget', v.epoch);
  expect(v).toMatchObject({ enabled: false, shared: false, state: 'unknown', rows: [] });
  expect(v.last_checked).toBeUndefined();
  await json(await request.post('/api/plugins/reaper-plugin/enable'));
  v = await check('view');
  expect(v).toMatchObject({ available: true, enabled: false, state: 'unknown', rows: [] });
  expect((await post('refresh', granted)).status()).toBe(409);
  expect((await json(await request.get(`${api}/projects`))).revision).toBe(before.revision);
});

test('an explicit owner request targets the attached synthetic song without launching REAPER', async ({
  request
}) => {
  test.skip(
    process.env.ORI_TEST_VERIFIED_REAPER !== '1',
    'needs the signed application; the resume server suppresses all desktop opens'
  );
  const { api } = await seedRecentLibrary(request);
  const res = await request.post(`${api}/projects/EP/open-in-app`, {
    headers: { Origin: new URL(process.env.PLAYWRIGHT_BASE_URL!).origin },
    data: { workspace_id: 'finder-child' }
  });
  expect(res.ok(), await res.text()).toBe(true);
  expect(await res.json()).toEqual({ suppressed: true });
});

test('the Home still serves its own HTML dashboard separately from the local snapshot', async ({
  request
}) => {
  const { check } = await seedRecentLibrary(request);
  const before = await check('view');
  const base = '/api/workspaces/finder-home/surfaces';
  const { surfaces } = await json(await request.get(base));
  const key = 'user:ori.dashboard:dashboard:main';
  expect(surfaces).toContainEqual(expect.objectContaining({ key, available: true }));
  const { frame_url } = await json(
    await request.post(`${base}/${encodeURIComponent(key)}/sessions`)
  );
  expect(frame_url).toMatch(/^\/api\/workspace-surfaces\/frames\//);
  const frame = await request.get(frame_url);
  expect(frame.ok()).toBe(true);
  expect(await frame.text()).toContain('<h1>My mix notes</h1>');
  expect(await check('view')).toEqual(before);
});

// home-song-tree R34: the Recent Projects panel lives on the Home's Team and
// settings page with its folder controls (the song list itself moved to the
// Home's Songs dialog, home-songs-list), with the same permission, buttons and
// panel id.
test('Recent Projects on the Home’s page returns to B’s note', async ({ page, request }) => {
  const { check, list } = await seedRecentLibrary(request);
  let v = await check('view');
  if (v.enabled) await check('forget', v.epoch);
  list();
  await installLocalCdn(page);
  await page.setViewportSize({ width: 390, height: 844 });
  let refreshes = 0;
  page.on('request', r => {
    if (r.url().endsWith('/recent-projects') && r.postDataJSON()?.action === 'refresh') refreshes++;
  });
  await page.goto('/workspaces/music-production-home?mode=dashboard');
  await expect(
    page
      .frameLocator('[data-cmd-dashboard-host] iframe')
      .getByRole('heading', { name: 'My mix notes' })
  ).toBeVisible();
  expect(refreshes).toBe(0);
  // The workspace page no longer carries the panel; an older link to it is
  // forwarded to the Home's page with the same anchor.
  await page.goto('/workspaces/music-production-home#reaper-recent-projects');
  await expect(page).toHaveURL(
    /\/workspaces\/music-production-home\/assistant#reaper-recent-projects$/
  );
  const panel = page.getByRole('region', { name: 'REAPER Recent Projects' });
  await expect(panel).toHaveAttribute('id', 'reaper-recent-projects');
  await expect(panel.getByRole('button', { name: 'Allow for this Home' })).toBeVisible();
  expect(refreshes).toBe(0);
  await panel.getByRole('button', { name: 'Allow for this Home' }).press('Enter');
  const first = panel.getByRole('listitem').first();
  await expect(first).toContainText('Night Drive');
  await expect(first).toContainText('Compare the two vocal takes');
  await expect(first).toContainText('Next step: Comp the bridge.');
  const setup = panel
    .getByRole('listitem')
    .filter({ hasText: 'Coda' })
    .getByRole('button', { name: 'Set up workspace…' });
  const ids = async () =>
    (await json(await request.get('/api/workspaces'))).folders
      .map((w: { id: string }) => w.id)
      .sort();
  const before = await ids();
  await setup.press('Enter');
  await page
    .locator('[data-library-sheet="finder-home"]')
    .getByRole('button', { name: 'Cancel' })
    .press('Enter');
  await expect(setup).toBeFocused();
  expect(await ids()).toEqual(before);
  const initial = refreshes;
  await first.getByRole('button', { name: 'Open workspace' }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/ep-workspace$/);
  await page.goBack();
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await expect.poll(() => refreshes).toBeGreaterThan(initial);
  await panel.screenshot({
    path: 'tasks/evidence-music-project-resume/recent-projects-narrow.png'
  });
  await json(await request.post('/api/plugins/reaper-plugin/disable'));
  try {
    await page.reload();
    await expect(panel).toContainText('Showing the previous check');
    await expect(panel).toContainText('Last checked');
    await panel.getByRole('button', { name: 'Forget', exact: true }).press('Enter');
    await expect(panel.getByRole('listitem')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Forget', exact: true })).toHaveCount(0);
  } finally {
    await json(await request.post('/api/plugins/reaper-plugin/enable'));
  }
  const forgotten = refreshes;
  await page.reload();
  await expect(panel.getByRole('button', { name: 'Allow for this Home' })).toBeVisible();
  expect(refreshes).toBe(forgotten);
});

test('the bound Portfolio Manager answers from the shared snapshot, not the live reader', async ({
  request
}) => {
  await recentManagerChat(request);
});

test('the previous reviewed pair retains its session notes and save dates without recents', async ({
  request
}) => {
  test.skip(
    process.env.ORI_RESUME_REVIEWED_PAIR !== '1',
    'requires the previous reviewed releases (Music 0.5.0 and REAPER 0.12.1)'
  );
  const { api, check, post } = await seedRecentLibrary(request);
  const { plugins } = await json(await request.get('/api/plugins'));
  expect(plugins.map((p: { version: string }) => p.version).sort()).toEqual(['0.12.1', '0.5.0']);
  const v = await check('view');
  expect(v).toMatchObject({
    available: false,
    enabled: false,
    shared: false,
    state: 'unknown',
    rows: []
  });
  expect((await post('allow', v.epoch)).ok()).toBe(false);
  const resume = await json(await request.get(`${api}/resume`));
  expect(resume.cards[0].session.recap).toBe('Compare the two vocal takes');
  const saved = await json(
    await request.get(
      `${api}/projects?sort=last_saved&direction=desc&page_size=25&folder_sections=1`
    )
  );
  expect(saved.rows[0]).toMatchObject({ name: 'First Light', last_saved_at: expect.any(String) });
});
