import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { installLocalCdn } from './helpers/offline-cdn';

// Fresh TMPDIR="$PWD/.tmp/" ORI_DEMO_SPLIT_PROFILE=1 ORI_DEMO_NO_CODEX=1 wt demo.
const sandbox = process.env.ORI_STARTERS_SANDBOX;
test.skip(!sandbox, 'Requires an isolated split-profile demo');
test.describe.configure({ retries: 0, timeout: 90000 });
test('Explore locally without a model or folder managers', async ({ page, request, baseURL }) => {
  page.setDefaultTimeout(10000);
  const root = realpathSync(sandbox!);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const home = join(root, 'home');
  expect(realpathSync(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  const post = async (url: string, data: object) => {
    const res = await request.post(url, { data, headers: { Origin: baseURL! } });
    expect(res.ok(), await res.text()).toBeTruthy();
    return res.json();
  };
  const pa = async () =>
    (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  const before = await pa();
  expect(before.state).toBe('needs_hire');
  const seed = (name: string, content = '') => {
    const path = join(home, name);
    mkdirSync(dirname(path), { recursive: true, mode: 0o750 });
    expect(realpathSync(dirname(path))).toBe(dirname(path));
    writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
  };
  seed('Documents/Software/ori-agent/go.mod', 'module example.org/demo');
  const repo = join(home, 'Documents/Software/ori-agent');
  seed(
    'Documents/Software/ori-agent/.git/worktrees/review/gitdir',
    join(home, 'Documents/Software/review/.git') + '\n'
  );
  seed('Documents/Software/ori-agent/.git/worktrees/review/commondir', '../..\n');
  seed('Documents/Software/review/.git', 'gitdir: ../ori-agent/.git/worktrees/review\n');
  seed('Documents/Software/uncertain/.git', 'gitdir: ../private\n');
  seed('Documents/Software/other/package.json', '{}');
  seed('Documents/Software/deep/a/b/c/d/example.go');
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const category = page.locator('dialog.home-categories[open]');
  const press = (name: string) => category.getByRole('button', { name, exact: true }).click();
  const modal = page.locator('dialog.idea-dialog[open]');
  const drawer = page.locator('#personalAssistantPanel');
  const ideas = modal.or(page.locator('#assistantIdeas:visible'));
  const choose = (name: string) => ideas.getByRole('button', { name, exact: true }).click();
  const draft = page.locator('#personalAssistantInput');
  const trigger = page.locator('#assistantIdeasButton');
  const marker = page.locator('.ws-map-tile.is-hq [data-map-ideas]');
  const shot = async (name: string) => {
    if (await ideas.isVisible())
      expect(await ideas.evaluate(el => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(
        1
      );
    await page.screenshot({
      path: join('tasks/evidence-category-exploration-ideas', name + '.png'),
      animations: 'disabled'
    });
  };
  const actions: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/home-categories')) actions.push(r.postDataJSON().action);
    if (
      r.method() === 'POST' &&
      /\/(chat|manager-review|music-base|everyday-folders)$/.test(r.url())
    )
      actions.push(r.url());
  });
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: '' });
  await post('/api/personal-assistant/hire', {
    request_id: 'starter-hire',
    if_version: before.state_version || 0,
    display_name: 'Atlas',
    focus_areas: ['plan_my_day']
  });
  await page.goto('/');
  await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
  await page.locator('#personalAssistantHQBuild').click();
  await page.locator('[data-private-defer]').click();
  await expect(category.locator('.hc-home .hc-full-path')).toHaveText(home, { timeout: 15000 });
  await press('Clear all');
  await category.getByRole('checkbox', { name: 'Documents', exact: true }).check();
  await press('Scan locally instead');
  await expect(category).toContainText('Software');
  actions.length = 0;
  await press('Done');
  await expect(page.locator('#homeCockpit')).toHaveAttribute('data-view', 'map');
  await expect(marker).toBeVisible();
  await shot('01-home');
  await marker.click();
  await expect(ideas.locator('.pa-starter')).toHaveCount(3);
  await shot('02-starters');
  await page.keyboard.press('Escape');
  await expect(draft).toBeFocused();
  await draft.fill('Keep my own draft');
  await trigger.click();
  await ideas.getByText('Make a short list').click();
  const field = ideas.getByRole('textbox');
  await field.fill('Prioritize my week');
  await choose('Show my next step');
  await expect(ideas.locator('.pa-starter-result')).toContainText('Prioritize my week');
  await shot('03-edit');
  await choose('← Back to chat');
  await expect(draft).toHaveValue('Keep my own draft');
  await expect(draft).toBeFocused();
  await page.locator('#personalAssistantClose').click();
  const software = page.locator('nav.destinations [data-category="Software"]');
  await software.click();
  await press('Ideas for Software');
  await expect(modal).toContainText('Plan a release');
  await expect(drawer).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => (document.documentElement.dataset.bsTheme = 'dark'));
  await shot('04-category');
  expect(actions.filter(a => !['ideas', 'navigation', 'open'].includes(a))).toEqual([]);

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(drawer).toBeHidden();
  await page.locator('#personalAssistantLauncher').click();
  await expect(draft).toHaveValue('Keep my own draft');
  await draft.fill('');
  const close = () => page.locator('#personalAssistantClose').click();
  await close();
  await software.click();
  await press('Explore Software');
  await category.getByRole('checkbox', { name: dirname(repo), exact: true }).check();
  await category.getByRole('checkbox', { name: /Verify Git checkouts/ }).check();
  await press('Scan locally');
  await expect(category).toContainText('Verified linked checkout');
  await press('Ideas for Software');
  await expect(modal).toContainText('Partial First Look');
  await expect(ideas).toContainText('uncertain');
  await expect(ideas).not.toContainText('Manage review');
  await expect(ideas).not.toContainText('Manage uncertain');
  await shot('05-projects');
  const manage = () => ideas.getByText('Manage ori-agent', { exact: true }).click();
  await manage();
  await expect(ideas).toContainText('1 verified linked checkout');
  await ideas.getByLabel('Choose project help').selectOption({ label: 'Triage bugs' });
  await field.fill('Prioritize the first launch error');
  await choose('Show my next step');
  await expect(ideas.locator('.pa-starter-result')).toContainText('failing example');
  await expect(modal.getByRole('button', { name: 'Copy plan' })).toBeInViewport();
  await shot('06-project-plan');
  await choose('Review project');
  await expect(ideas).toContainText('README');
  await expect(ideas.getByText('Read files & review')).toBeInViewport();
  await shot('07-disclosure');
  await choose('Not now');
  const workspaces = async () => (await (await request.get('/api/workspaces')).json()).workspaces;
  expect(await workspaces()).toHaveLength(1);
  expect(readFileSync(join(repo, 'go.mod'), 'utf8')).toBe('module example.org/demo');
  const { folder } = await post('/api/workspaces', { name: 'Code desk', blank: true });
  await post('/api/workspaces/' + folder.id + '/directories', { name: 'ori-agent', path: repo });
  await choose('← All ideas');
  await manage();
  await expect(ideas).not.toContainText('Review project');
  await choose('Open Code desk');
  await expect(page).toHaveURL(/\/workspaces\/[^/]+/);
  await expect(page.getByRole('heading', { name: 'Code desk', exact: true })).toBeVisible();
  await shot('08-workspace');
  await software.click();
  await press('Ideas for Software');
  await expect(category).toHaveCount(0);
  await expect(modal.getByLabel('Ideas by category')).toHaveValue('Software');
  await expect(drawer).toBeHidden();
  await ideas.getByText('Manage other', { exact: true }).click();
  await choose('Review project');
  await expect(drawer).toBeHidden();
  await choose('Read files & review');
  await expect(modal).toHaveCount(0);
  await expect(page.locator('#personalAssistantFolderOffer')).toContainText('other');
  await expect(page.locator('#personalAssistantFolderOffer')).toBeInViewport();
  await expect(ideas).toBeHidden();
  await shot('09-existing-review');
  expect(await workspaces()).toHaveLength(2);
  const hq = (await pa()).hq_workspace_id;
  const api = '/api/personal-assistant/home-categories';
  const add = async (name: string) => {
    const { revision } = await post(api, { hq, action: 'open' });
    await post(api, { hq, action: 'add-categories', revision, labels: [name] });
  };
  const openIdeas = async () => {
    await page.goto('/?view=map');
    // A restored conversation can cover HQ while the map is rendering.
    const restored = page.locator('#personalAssistantClose');
    await page.addLocatorHandler(restored, close);
    try {
      await marker.click();
    } finally {
      await page.removeLocatorHandler(restored);
    }
    await expect(ideas.getByLabel('Ideas by category')).toBeVisible();
  };
  const preview = () => ideas.getByText('Music Production Base', { exact: true }).click();
  await add('Music');
  await openIdeas();
  await ideas.getByLabel('Ideas by category').selectOption('Music');
  await expect(ideas).toContainText('Make a mixtape');
  await expect(ideas).not.toContainText('Music Production Base');
  await expect(ideas).not.toContainText('Partial First Look');
  await shot('10-music');
  await choose('I’m making several songs. Help me track them.');
  await preview();
  await expect(ideas).toContainText('You chose to keep track');
  await expect(ideas).toContainText('Download and enable');
  await expect(ideas.getByRole('button', { name: 'Review setup', exact: true })).toBeVisible();
  await shot('11-production-goal');
  await choose('Not now');
  await expect(ideas).toContainText('Make a mixtape');
  await expect(ideas).not.toContainText('Music Production Base');
  await add('Music Production');
  await openIdeas();
  await preview();
  await expect(ideas).toContainText('You confirmed Music Production');
  await choose('Not now');
  // Only a disposable installed-record fixture. No package, download or model.
  const store = join(root, 'data/plugins');
  mkdirSync(store, { recursive: true, mode: 0o750 });
  expect(realpathSync(store)).toBe(store);
  const record = join(store, 'installed.json');
  writeFileSync(record, 'invalid', { flag: 'wx', mode: 0o600 });
  await preview();
  await expect(ideas).toContainText('Plugin check unavailable');
  await expect(ideas).not.toContainText('Review setup');
  await shot('12-unavailable');
  await choose('Not now');
  const plugin = {
    name: 'music-project-management',
    version: '0.17.0',
    format: 'claude',
    source: 'https://github.com/johnjallday/music-project-management#sha=' + 'a'.repeat(40),
    enabled: true,
    generation: 1,
    component_fingerprint: 'b'.repeat(64),
    workspace_surfaces: {
      protocol: { min: 1, max: 1 },
      requires_host_features: ['independent_program_homes_v1'],
      assistant_program_homes: [
        {
          schema_version: 1,
          version: 1,
          id: 'music-producer-assistant',
          station_name: 'Music Production',
          default_primary_name: 'Portfolio Manager',
          hire_title: 'Staff this Home',
          roles: [
            {
              id: 'portfolio_manager',
              label: 'Portfolio Manager',
              required: true,
              primary: true,
              role: 'orchestrator',
              system_prompt: 'Coordinate bounded work.'
            }
          ],
          stages: [{ id: 'foundation', label: 'Foundation', accepted_completion_threshold: 0 }],
          reflection: {
            minimum_projects: 3,
            cadence_hours: 168,
            max_projects: 8,
            max_events_per_project: 8,
            max_candidates: 8,
            max_evidence: 8,
            rubric: 'Use approved evidence.'
          }
        }
      ]
    }
  };
  writeFileSync(record, JSON.stringify([plugin]));
  await preview();
  await expect(ideas).toContainText('Enabled and ready');
  await expect(ideas.getByRole('button', { name: 'Review setup', exact: true })).toBeVisible();
  await shot('13-ready');
  expect(actions.filter(a => a.endsWith('/music-base'))).toHaveLength(0);
  await choose('Review setup');
  const setup = page.locator('dialog[open]');
  await expect(setup.locator('.first-music')).toContainText('Already enabled');
  await shot('14-setup');
  await setup.getByRole('button', { name: 'Close setup' }).click();
  await expect(setup).toHaveCount(0);
  expect(actions.filter(a => a.endsWith('/music-base'))).toHaveLength(1);
  expect(await workspaces()).toHaveLength(2);
  const studio = (
    await post('/api/workspaces', { name: 'Track room', kind: 'group', unstaffed_group: true })
  ).folder;
  // Seed both records in the disposable demo. Let discovery validate the
  // actual owner, matching provider pin and native experience before the visit.
  const fixture = JSON.parse(
    execFileSync('go', ['run', './tests/helpers/testdata/ideas-music.go'], {
      input: JSON.stringify(plugin),
      encoding: 'utf8'
    })
  );
  const database = join(root, 'data/sessions.db');
  const file = join(home, 'Ori Workspaces/track-room/workspace.json');
  for (const path of [database, file, record]) expect(realpathSync(path)).toBe(path);
  const room = JSON.parse(readFileSync(file, 'utf8'));
  expect(room.id).toBe(studio.id);
  expect(room.assistant_program_state).toBeUndefined();
  execFileSync('python3', [
    '-c',
    `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    row = db.execute("UPDATE workspaces SET assistant_program_json=? WHERE id=? AND owner_user_id='local' AND name='Track room' AND coalesce(assistant_program_json,'') IN ('','null','{}')", sys.argv[2:])
    assert row.rowcount == 1
`,
    database,
    JSON.stringify({ state: fixture.state }),
    studio.id
  ]);
  writeFileSync(
    file,
    JSON.stringify({ ...room, owner_user_id: 'local', assistant_program_state: fixture.state })
  );
  const discovery = async () =>
    (await (await request.get('/api/workspaces?discovery_hq=' + encodeURIComponent(hq))).json())
      .groups[studio.id].kind;
  expect(await discovery()).toBe('music-unavailable');
  writeFileSync(record, JSON.stringify([fixture.record]));
  expect(await discovery()).toBe('music');
  await openIdeas();
  await preview();
  await expect(ideas).not.toContainText('Review setup');
  await expect(ideas.getByText('Open Track room')).toBeVisible();
  await shot('15-existing');
  await choose('Open Track room');
  await expect(page).toHaveURL(/\/workspaces\/[^/]+\?mode=details/);
  expect(await workspaces()).toHaveLength(3);

  await openIdeas();
  await choose('Save Manage ori-agent');
  await expect(ideas.getByRole('button', { name: 'Unsave Manage ori-agent' })).toBeVisible();
  await choose('Dismiss Manage other');
  await expect(ideas.getByText('Manage ori-agent', { exact: true })).toBeVisible();
  await expect(ideas).not.toContainText('Manage other');
  await openIdeas();
  await expect(ideas).not.toContainText('Manage other');
  await choose('Saved');
  await expect(ideas).toContainText('Manage ori-agent');
  await shot('16-saved');
  await choose('Unsave Manage ori-agent');
  await expect(ideas).toContainText('No saved ideas');
  await shot('17-unsaved');
  await choose('For you');
  await choose('Save Manage ori-agent');
  await expect(ideas.getByRole('button', { name: 'Unsave Manage ori-agent' })).toBeVisible();
  await close();
  const nav = page.locator('nav.destinations');
  const shortcut = (name: string, key: string) =>
    nav.locator('[data-category-' + key + '="' + name + '"]');
  const production = 'Music Production';
  const softwareToggle = shortcut('Software', 'toggle');
  await softwareToggle.focus();
  await page.keyboard.press('Enter');
  await expect(softwareToggle).toBeFocused();
  await expect(software.locator('small')).toHaveText('2 findings');
  await expect(shortcut('Software', 'findings').locator('small')).toHaveText('2');
  await expect(shortcut('Software', 'folders').locator('small')).toHaveText('1');
  await expect(shortcut('Software', 'saved').locator('small')).toHaveText('1');
  await expect(shortcut('Software', 'ideas').locator('small')).toHaveText('4');
  const starts = actions.filter(a => a === 'look-start').length;
  await shortcut('Software', 'folders').click();
  await expect(category.getByRole('heading', { name: 'Connected folders' })).toBeVisible();
  await expect(category.getByLabel('Category for ' + dirname(repo), { exact: true })).toHaveValue(
    'Software'
  );
  await expect(category).not.toContainText('ori-agent');
  await shot('43-connected-folders');
  await press('Category overview');
  await expect(category).toContainText('View findings');
  await press('Done');
  await shortcut('Software', 'findings').click();
  await expect(category).toContainText('Findings for Software');
  await expect(category).toContainText('Verified linked checkout');
  await press('Done');
  await expect(softwareToggle).toHaveAttribute('aria-expanded', 'true');
  await shortcut(production, 'toggle').click();
  await expect(nav.locator('[data-category="Music Production"] small')).toHaveText('0 findings');
  await expect(shortcut(production, 'saved').locator('small')).toHaveText('0');
  await expect(shortcut(production, 'ideas').locator('small')).toHaveText('4');
  await shortcut(production, 'findings').click();
  await expect(category).toContainText('Where should I look?');
  await category.getByRole('button', { name: 'Close', exact: true }).click();
  expect(actions.filter(a => a === 'look-start')).toHaveLength(starts);
  await shortcut(production, 'ideas').click();
  await expect(modal.getByLabel('Ideas by category')).toHaveValue(production);
  await expect(drawer).toBeHidden();
  await choose('Save Finish one song');
  await expect(shortcut(production, 'saved').locator('small')).toHaveText('1');
  await choose('Done');
  await expect(shortcut(production, 'ideas')).toBeFocused();
  await shot('20-category-shortcuts');
  await shortcut('Software', 'saved').click();
  await expect(ideas.getByLabel('Ideas by category')).toHaveValue('Software');
  await expect(ideas).toContainText('Manage ori-agent');
  await expect(ideas).not.toContainText('Finish one song');
  await shot('21-software-saved');
  await choose('Close');
  // A second view can already be open behind a category dialog. Invalidate
  // its stale suggestions after a decision, leaving the chat draft intact.
  await page.locator('#personalAssistantLauncher').click();
  await draft.fill('Keep this in chat');
  await trigger.click();
  const chatIdeas = page.locator('#assistantIdeas');
  await chatIdeas.getByLabel('Ideas by category').selectOption(production);
  await expect(chatIdeas).toContainText('Try a new arrangement');
  await shortcut(production, 'ideas').click();
  await modal.getByRole('button', { name: 'Dismiss Try a new arrangement' }).click();
  await expect(modal).toContainText('Finish one song');
  await expect(modal).not.toContainText('Try a new arrangement');
  await modal.getByRole('button', { name: 'Done' }).click();
  await expect(chatIdeas).toBeHidden();
  await expect(draft).toHaveValue('Keep this in chat');
  await draft.fill('');
  await close();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Places', exact: true }).click();
  await expect(shortcut(production, 'saved')).toBeInViewport();
  await shot('22-mobile-places');
  await shortcut(production, 'saved').click();
  await expect(ideas.getByLabel('Ideas by category')).toHaveValue(production);
  await expect(ideas).not.toContainText('Manage ori-agent');
  await expect(ideas).toContainText('Finish one song');
  await shot('23-production-saved');
  await choose('Unsave Finish one song');
  await expect(ideas).toContainText('No saved ideas for Music Production');
  await choose('Done');
  await expect(page.getByRole('button', { name: 'Places', exact: true })).toBeFocused();
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(shortcut(production, 'saved').locator('small')).toHaveText('0');
  await software.click();
  await press('Ideas for Software');
  await expect(ideas).not.toContainText('Manage other');
  await choose('Saved');
  await manage();
  await field.fill('Check this before sharing');
  expect(realpathSync(repo)).toBe(repo);
  renameSync(repo, repo + '-old');
  mkdirSync(repo, { mode: 0o750 });
  await choose('Show my next step');
  await expect(ideas).toContainText('Couldn’t verify');
  await expect(ideas).not.toContainText('ori-agent');
  await expect(ideas).not.toContainText('Code desk');
  await expect(shortcut('Software', 'saved').locator('small')).toHaveText('0');
  await expect(shortcut('Software', 'ideas').locator('small')).toHaveText('3');
  await expect(software.locator('small')).toHaveText('1 finding');
  await expect(shortcut('Software', 'findings').locator('small')).toHaveText('1');
  await expect(shortcut('Software', 'folders').locator('small')).toHaveText('1');
  await shot('18-replaced');
  await openIdeas();
  await choose('Saved');
  await expect(ideas).toContainText('No saved ideas');
  await expect(ideas).not.toContainText('ori-agent');
  await shot('19-cleared');
  await choose('For you');
  await expect(ideas).not.toContainText('Manage other');
  await expect(ideas.locator('.pa-starter.manage')).toHaveCount(1);
  await expect(ideas).not.toContainText('ori-agent');

  // The same Places menu is present on workspace pages without Home's cockpit.
  await close();
  await nav.locator('[data-destination="' + hq + '"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-guided-hq', hq);
  await expect(page.locator('#everydayFolders')).toHaveCount(0);
  await shortcut(production, 'toggle').click();
  actions.length = 0;
  await shortcut(production, 'ideas').click();
  await expect(category).toHaveCount(0);
  await expect(modal).toHaveAccessibleName('Ideas');
  await expect(modal.getByLabel('Ideas by category')).toHaveValue(production);
  await expect(drawer).toBeHidden();
  await expect(ideas.getByRole('button', { name: 'For you', pressed: true })).toBeVisible();
  await expect(ideas).toContainText('Finish one song');
  await expect(ideas).not.toContainText('Plan a release');
  await shot('44-hq-ideas');
  await preview();
  await expect(modal.getByRole('button', { name: 'Open Track room' })).toBeVisible();
  await expect(drawer).toBeHidden();
  await choose('Not now');
  await choose('Save Finish one song');
  await expect(shortcut(production, 'saved').locator('small')).toHaveText('1');
  await choose('Saved');
  await expect(modal).toContainText('Finish one song');
  await expect(modal).not.toContainText('Choose a session');
  await modal.getByLabel('Ideas by category').selectOption('Software');
  await expect(modal).toContainText('No saved ideas for Software');
  await choose('For you');
  await expect(modal).toContainText('Plan a release');
  await choose('Done');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Places', exact: true }).click();
  await shortcut(production, 'saved').click();
  await expect(category).toHaveCount(0);
  await expect(modal.getByLabel('Ideas by category')).toHaveValue(production);
  await expect(drawer).toBeHidden();
  await expect(ideas.getByRole('button', { name: 'Saved', pressed: true })).toBeVisible();
  await expect(ideas).toContainText('Finish one song');
  await expect(ideas).not.toContainText('Music Production Base');
  await expect(page.locator('body')).toHaveAttribute('data-guided-hq', hq);
  await shot('45-hq-saved');
  await choose('Unsave Finish one song');
  await expect(ideas).toContainText('No saved ideas for Music Production');
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(drawer).toBeHidden();
  expect(actions.filter(a => !['ideas', 'navigation'].includes(a))).toEqual([]);
  expect(await workspaces()).toHaveLength(3);
});
