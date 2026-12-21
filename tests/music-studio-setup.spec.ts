import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { openSongsList } from './helpers/music-home-songs';
import { music016StudioQuestions } from './helpers/reviewed-folder-packages';
import { confirmCreatorFinalAction } from './helpers/confirm-reviewed-creation';

// Opt-in, disposable local servers only. Stage Music and its project plugin,
// two fixture applications and tests/fixtures/resource-studio/reaper-folders
// under the sandbox HOME. For 'existing', import the portable Home exported by
// TestExportHomeSongsDialogFixture with ORI_STUDIO_SETUP_FIXTURE=1. Reuse the
// same server data after restarting for 'restart'. Point ORI_STUDIO_SETUP_SANDBOX
// at the disposable HOME for the mixed library or custom folder. 'fresh' and
// 'folder' each need an empty Base inventory, not the other server's sandbox.
const scenario = process.env.ORI_STUDIO_SETUP_CASE;
const shots = process.env.ORI_STUDIO_SETUP_SHOTS || 'test-results/music-studio-setup';
const goal = 'Finish the harmonies on the EP';
const headers = { 'X-Requested-With': 'XMLHttpRequest' };

function projectSnapshot() {
  const sandbox = process.env.ORI_STUDIO_SETUP_SANDBOX;
  if (!sandbox) throw Error('Set ORI_STUDIO_SETUP_SANDBOX to the disposable demo HOME');
  const root = join(sandbox, 'home-songs-dialog-fixture', 'Song Library');
  const tree = readdirSync(root, { recursive: true, encoding: 'utf8' }).sort();
  expect(tree.filter(p => p.endsWith('.rpp'))).toHaveLength(7);
  expect(tree.filter(p => p.endsWith('.logicx'))).toHaveLength(1);
  return tree.map(name => {
    const path = join(root, name);
    const stat = lstatSync(path);
    expect(stat.isSymbolicLink()).toBe(false);
    return [
      name,
      stat.mtimeMs,
      stat.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'folder'
    ];
  });
}

test.skip(
  !['existing', 'restart', 'fresh', 'folder'].includes(scenario || ''),
  'isolated studio setup demo only'
);

test('Music Manager: studio setup, review and session suggestion', async ({
  page,
  request,
  baseURL
}) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  const fresh = scenario === 'fresh' || scenario === 'folder';
  if (scenario === 'folder') test.setTimeout(120_000);
  const before = fresh ? null : projectSnapshot();
  const get = async (url: string) => {
    const response = await request.get(url);
    expect(response.ok(), url).toBeTruthy();
    return response.json();
  };
  async function post(url: string, data: object) {
    const response = await request.post(url, { data, headers });
    expect(response.ok(), url).toBeTruthy();
    return response.json();
  }
  let id = 'songs-home';
  if (fresh) {
    expect((await get('/api/workspaces')).folders).toHaveLength(0);
    const template = (await get('/api/workspaces/group-templates')).group_templates.find(
      (t: any) => t.provider?.plugin_id === 'music-project-management'
    );
    const input = {
      group_template_id: template.id,
      revision: template.revision,
      name: 'New Music Base'
    };
    const review = await post('/api/workspaces/group-templates/review', input);
    const created = await post('/api/workspaces/group-templates/commit', {
      ...input,
      group_review_token: review.group_template_review.review_token,
      idempotency_key: 'studio-setup-fresh'
    });
    id = created.group_template.home_workspace_id;
    await page.setViewportSize({ width: 375, height: 770 });
    await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  }
  const slug = (await get('/api/workspaces')).folders.find((f: any) => f.id === id).folder_slug;
  const base = `/workspaces/${slug}`;
  const api = `/api/workspaces/${id}/assistant-program/profile`;
  const commits: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST') commits.push(new URL(r.url()).pathname);
  });
  const shot = async (name: string) => {
    const dialog = page.locator('.studio-interview[open]').last();
    if (await dialog.isVisible())
      expect(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `${shots}/${scenario}-${name}.png` });
  };
  const wizard = page.locator('dialog.studio-interview').first();
  const click = async (name: string) =>
    page.getByRole('button', { name, exact: true }).last().click();
  const files = () => page.goto(base + '?mode=files', { waitUntil: 'domcontentloaded' });
  const overview = page.locator('[data-studio-overview]');
  async function openOverview() {
    await page.locator('[data-cmd-view-mode="details"]').click();
    await expect(overview).toBeInViewport();
    await expect(page.locator('[data-cmd-program-destinations] [data-studio-setup]')).toHaveCount(
      0
    );
    expect(await overview.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await files();
  if (scenario === 'restart') {
    await expect(page.locator('[data-assistant-program-entry]')).toBeVisible();
    await expect(page.locator('[data-studio-setup]')).toHaveCount(0);
    await openOverview();
    await expect(page.locator('[data-studio-setup]')).toHaveCount(0);
    await click('Edit studio setup');
    await expect(wizard).toContainText('Record chorus vocals first');
    await expect(wizard).toContainText('92 BPM');
    await click('Close');
    await page.goto(base + '/assistant#homeProfilePanel');
    await expect(page.locator('#studioSetup')).toContainText(goal);
    await expect(page.locator('#studioSetup')).toContainText('Vocals');
    await shot('settings');
    await files();
    const list = await openSongsList(page);
    await expect(list.locator('#projectLibraryRows tr')).toHaveCount(8);
    await list.getByRole('button', { name: 'Inspect Glass Hours' }).click();
    await list.getByRole('tab', { name: 'Sessions' }).click();
    await click('Plan a session');
    const plan = page.getByRole('dialog', { name: 'Plan a studio session' });
    await expect(plan.getByLabel('Session goal')).toHaveValue(goal);
    await expect(plan).toContainText('Suggested from Your studio.');
    await shot('session');
    await plan.getByRole('button', { name: 'Cancel' }).click();
    expect(commits.filter(p => p.includes('/templates/') || p.includes('/goals/'))).toEqual([]);
    expect(projectSnapshot()).toEqual(before);
    return;
  }
  await expect(page.locator('[data-studio-setup]')).toBeVisible();
  await shot('files');
  await openOverview();
  const program = await get(`/api/workspaces/${id}/assistant-program`);
  await expect(overview).toContainText(program.studio_manager || 'No agent required');
  await overview.scrollIntoViewIfNeeded();
  await shot('overview');
  await click('Set up your studio');
  await expect(wizard).toContainText(
    program.studio_manager
      ? `Studio setup for ${program.studio_manager}`
      : 'Self-guided studio setup'
  );
  // The pinned package supplies all prompts together. Older Bases keep Ori's wording.
  const pinned = (await get(api)).studio_questions;
  if (['0.16.0', '0.16.1', '0.17.0'].includes(program.provider_upgrade.installed_version)) {
    expect(pinned).toEqual(music016StudioQuestions);
  }
  const questions = pinned ?? {
    main_daw: 'What’s your main DAW?',
    other_daws: 'Do you use any other DAWs?',
    templates: 'Do you use project templates?',
    template_picks: 'Which project templates do you use?',
    template_answers: {
      uses_templates: 'Yes, I use templates',
      wants_to_try_templates: 'Not yet, but I’d like to',
      scratch: 'No, I start from scratch'
    },
    resources: 'What do you reach for?',
    workflow: 'How do you like to work?',
    goal: 'What would you like to accomplish?',
    review: 'Does this sound right?'
  };
  const choices = questions.template_answers;
  await expect(wizard).toContainText(questions.main_daw);
  await expect(wizard.getByRole('radio', { checked: true })).toHaveCount(0);
  await click('Detect DAWs');
  const daw = wizard.getByRole('radio', { name: /REAPER/ });
  await expect(wizard).toContainText(fresh ? 'Detected' : 'Suggested · most songs');
  await expect(daw).not.toBeChecked();
  await daw.check();
  await shot('main-daw');
  if (fresh) {
    const detected = page.waitForResponse(r => r.url().endsWith('/profile/detect'));
    await click('Detect again');
    await detected;
    await click('Finish later');
    await expect(wizard).toHaveCount(0);
    await files();
    await click('Resume studio setup');
  } else await click('Next');
  await expect(wizard).toContainText(questions.other_daws);
  await expect(wizard).toContainText('Main DAW: REAPER');
  await expect(wizard.getByRole('checkbox', { name: /REAPER/ })).toHaveCount(0);
  expect((await get(api)).profile.studio_draft.daws).toMatchObject({
    primary: 'reaper',
    pending_others: true
  });
  await wizard.getByRole('checkbox', { name: fresh ? 'No other DAWs' : /Logic Pro/ }).check();
  await shot('other-daws');
  await click('Next');
  await expect(wizard).toContainText(questions.templates);
  const reviewAccess = wizard.getByRole('button', { name: 'Review template access' });
  const custom = wizard.getByRole('button', { name: 'Choose a custom folder…' });
  await expect(custom).toHaveCount(0);
  await expect(reviewAccess).toHaveCount(0);
  await shot('template-usage');
  if (fresh) {
    await wizard.getByRole('radio', { name: choices.wants_to_try_templates }).check();
    await expect(wizard).toContainText('Nothing will be created');
    await expect(reviewAccess).toHaveCount(0);
    await expect(custom).toHaveCount(0);
    await shot('interested');
    await click('Finish later');
    await expect(wizard).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await click('Resume studio setup');
    await expect(wizard).toContainText(questions.resources);
    await click('Back');
    await expect(wizard.getByRole('radio', { name: choices.wants_to_try_templates })).toBeChecked();
  }
  await wizard.getByRole('radio', { name: choices.uses_templates }).check();
  expect(
    commits.filter(p => p.includes('/templates/') || p.includes('/resource-catalog/'))
  ).toEqual([]);
  await expect(custom).toBeVisible();
  if (scenario === 'folder') {
    const sandbox = process.env.ORI_STUDIO_SETUP_SANDBOX!;
    expect(readFileSync(join(sandbox, '.ori-demo-owner'), 'utf8')).toContain(
      `worktree=${process.cwd()}`
    );
    const path = mkdtempSync(join(sandbox, 'Custom Templates '));
    const file = join(path, 'Live Choir.RPP');
    const original = '<REAPER_PROJECT 0.1 "7.80" 0\n>\n';
    writeFileSync(file, original, { mode: 0o600 });
    const modified = lstatSync(file).mtimeMs;
    await custom.click();
    await shot('setup');
    await click('Not now');
    expect((await get(api)).studio_folder.studio_id).toBeUndefined();
    await custom.click();
    const opened = page.context().waitForEvent('page');
    await page.getByRole('link', { name: /Set up REAPER Studio/ }).click();
    const setup = await opened;
    await setup.setViewportSize({ width: 1280, height: 900 });
    const creator = setup.locator('#addFolderModal');
    await expect(creator).toContainText('REAPER Studio');
    const next = creator.locator('#wizardNextBtn');
    await next.click();
    await expect(creator.locator('#workspaceGroupDestinationCard')).toContainText(
      'Existing verified group'
    );
    await next.click();
    await expect(creator.locator('#wizardStep3')).toBeVisible();
    const manager = creator.getByRole('button', {
      name: 'Set up Music Portfolio Manager',
      exact: true
    });
    if (await manager.count()) {
      await manager.click();
      await setup.getByRole('button', { name: 'Create and fill group role' }).click();
    }
    await creator
      .getByRole('button', { name: 'Create an agent for REAPER Studio Assistant' })
      .click();
    await setup.locator('[data-agent-create-field="name"]').fill('Studio Catalog Assistant');
    await expect(setup.locator('#toastContainer .toast.show')).toHaveCount(0, { timeout: 15_000 });
    await setup.locator('#createAgentBtn').click();
    await expect(setup.locator('#addAgentModal')).toBeHidden();
    await next.click();
    await expect(creator.locator('#workspaceReviewSummary')).toContainText('REAPER Studio');
    await confirmCreatorFinalAction(setup);
    await expect.poll(async () => (await get(api)).studio_folder?.studio_id).toBeTruthy();
    await setup.close();
    await click('Continue to folder');
    const dialog = page.locator('.studio-interview[open]').last();
    const input = dialog.getByLabel('Folder path on this computer');
    await input.fill('~');
    await click('Add and review');
    await expect(dialog.getByRole('alert')).not.toBeEmpty();
    await input.fill(`~/${basename(path)}`);
    await expect(dialog.getByRole('alert')).toBeEmpty();
    await shot('choose');
    await click('Add and review');
    await expect(dialog).toContainText('Only this folder');
    await expect(dialog).toContainText(path);
    await shot('review');
    await click('Not now');
    const { studio_id } = (await get(api)).studio_folder;
    const catalog = `/api/workspaces/${studio_id}/resource-catalog`;
    const pending = await get(catalog);
    expect(pending.revision).toBe(0);
    expect(pending.sources).toMatchObject([{ folder: true, approved: false }]);
    expect(commits.filter(p => p.endsWith('/sources/commit'))).toEqual([]);
    await custom.click();
    // The actual OS picker is off in a demo. Exercise its selection result;
    // the server still checks the path and serves the real catalog review.
    await page.route('**/api/folder-picker/select-path', route =>
      route.fulfill({ json: { success: true, selected: true, path } })
    );
    await click('Choose folder…');
    await expect(input).toHaveValue(path);
    await click('Add and review');
    await click('Approve and inspect');
    const pick = wizard.getByRole('checkbox', { name: /Live Choir/ });
    await expect(pick).toBeVisible({ timeout: 20_000 });
    await expect(wizard).toContainText(questions.template_picks);
    expect((await get(catalog)).operation.sources).toMatchObject([
      { source_id: pending.sources[0].source_id, state: 'complete' }
    ]);
    await pick.check();
    await wizard.getByLabel('Use for').fill('Live harmonies');
    await click('Update list');
    // Wait for the replacement form, not the same value on the old input.
    await expect(wizard.getByRole('heading', { name: questions.templates })).toBeFocused();
    await expect(wizard.getByLabel('Use for')).toHaveValue('Live harmonies');
    await wizard.getByLabel('Use for').scrollIntoViewIfNeeded();
    await shot('picked');
    await click('Finish later');
    await expect(wizard).toHaveCount(0);
    const draft = (await get(api)).profile;
    expect(draft.templates).toBeUndefined();
    expect(draft.studio_draft.templates.mode).toBe('preferred');
    expect(JSON.stringify(draft)).not.toContain('Custom Templates');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await click('Resume studio setup');
    await wizard.getByRole('checkbox', { name: 'Loops' }).check();
    await click('Next');
    await expect(wizard).toContainText('5 / 5');
    await wizard.getByLabel('My goal').fill(goal);
    await click('Next');
    await expect(wizard).toContainText('Live harmonies');
    await click('Confirm studio');
    await expect(wizard).toHaveCount(0);
    const confirmed = await get(api);
    expect(confirmed.studio_answers.templates).toEqual(draft.studio_draft.templates);
    expect(confirmed.profile.templates).toBeUndefined();
    expect(JSON.stringify(confirmed.profile)).not.toContain('Custom Templates');
    await openOverview();
    await click('Edit studio setup');
    await click('Edit Goal');
    await wizard.getByLabel('My goal').fill('Another take');
    await click('Review');
    await expect(wizard).toContainText('Another take');
    const removal = await request.delete(`${catalog}/folders/${pending.sources[0].source_id}`, {
      headers
    });
    expect(removal.ok()).toBeTruthy();
    await click('Confirm studio');
    await expect(wizard.getByRole('button', { name: 'Close and reload' })).toBeVisible();
    await click('Close and reload');
    await click('Resume studio setup');
    await expect(wizard).toContainText('Remove unavailable');
    await expect(pick).toHaveCount(0);
    await wizard.getByLabel(/Remove unavailable/).scrollIntoViewIfNeeded();
    await shot('withdrawn');
    expect((await get(api)).studio_answers.goal.text).toBe(goal);
    expect(commits.filter(p => p.endsWith('/sources/commit'))).toHaveLength(1);
    expect(
      commits.filter(
        p => p.includes('/templates/') || p.includes('song-details') || p.includes('/roots/')
      )
    ).toEqual([]);
    expect(lstatSync(file).mtimeMs).toBe(modified);
    expect(readFileSync(file, 'utf8')).toBe(original);
    return;
  }
  await reviewAccess.click();
  await expect(page.locator('.home-profile-dialog')).toContainText('ProjectTemplates');
  await shot('review-access');
  if (fresh) {
    await click('Not now');
    await click('Next');
    await expect(wizard).toContainText(questions.resources);
    expect((await get(api)).profile.studio_draft.templates).toEqual({ mode: 'uses_templates' });
    await click('Back');
    await wizard.getByRole('radio', { name: choices.scratch }).check();
    await expect(reviewAccess).toHaveCount(0);
    await expect(custom).toHaveCount(0);
    await shot('declined');
  } else {
    await click('Read templates');
    await expect(wizard).toContainText(questions.template_picks);
    await wizard.getByRole('checkbox', { name: 'Vocals' }).check();
    await wizard.getByRole('textbox', { name: 'Use for' }).fill('Stacked harmony parts');
    await shot('picked');
    await click('Finish later');
    await expect(wizard).toHaveCount(0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await click('Resume studio setup');
  }
  if (fresh) await click('Next');
  await expect(wizard).toContainText(questions.resources);
  await wizard.getByRole('checkbox', { name: fresh ? 'No preference' : 'Loops' }).check();
  await click('Next');
  if (fresh) {
    await expect(wizard).toContainText(questions.workflow);
    await wizard.getByRole('checkbox', { name: 'No preference' }).check();
    await shot('workflow');
    await click('Next');
  } else {
    await expect(wizard).toContainText(questions.goal);
    await expect(wizard).toContainText('5 / 5');
    await click('Back');
    await expect(wizard).toContainText(questions.resources);
    await click('Next');
    await click('Finish later');
    await expect(wizard).toHaveCount(0);
    await files();
    await openOverview();
    await click('Resume studio setup');
    await expect(wizard).toContainText('5 / 5');
    await shot('short-path');
    expect((await get(api)).profile.studio_draft.workflow).toBeUndefined();
  }
  await expect(wizard).toContainText(questions.goal);
  if (fresh) await wizard.getByRole('checkbox', { name: 'No preference' }).check();
  else await wizard.getByLabel('My goal').fill('Record the EP');
  await click('Next');
  await expect(wizard).toContainText(questions.review);
  if (!fresh) {
    await expect(wizard).toContainText('Optional');
    await shot('optional');
    await click('Edit Workflow and defaults');
    await expect(wizard).not.toContainText(questions.workflow);
    await expect(wizard.getByLabel('Tempo')).toHaveValue('');
    await wizard.getByLabel('Other workflow notes').fill('Record chorus vocals first');
    await wizard.getByLabel('Tempo').fill('92');
    await wizard.getByLabel('Sample rate').selectOption('48000');
    await shot('workflow');
    await click('Review');
    await expect(wizard).toContainText('92 BPM');
    await click('Edit Main DAW');
    await expect(daw).toBeChecked();
    await click('Next');
    await expect(wizard.getByRole('checkbox', { name: /Logic Pro/ })).toBeChecked();
    await click('Review');
    await click('Edit Goal');
    await wizard.getByLabel('My goal').fill(goal);
    await click('Review');
    await expect(wizard).toContainText(goal);
  }
  await shot('review');
  expect((await get(api)).studio_answers).toBeUndefined();
  await click('Confirm studio');
  await expect(wizard).toHaveCount(0);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-assistant-program-entry]')).toBeVisible();
  await expect(page.locator('[data-studio-setup]')).toHaveCount(0);
  const saved = await get(api);
  expect(saved.profile.studio_draft).toBeUndefined();
  expect(saved.profile.main_app.id).toBe('reaper');
  expect(saved.studio_answers.daws.apps.sort()).toEqual(
    fresh ? ['reaper'] : ['logic-pro', 'reaper']
  );
  expect(saved.studio_answers.templates.mode).toBe(fresh ? 'scratch' : 'preferred');
  if (fresh) expect(saved.profile.templates).toBeUndefined();
  else expect(projectSnapshot()).toEqual(before);
  expect(commits.filter(p => p.endsWith('/templates/commit'))).toHaveLength(fresh ? 0 : 1);
  expect(commits.filter(p => p.includes('song-details') || p.includes('/roots/'))).toEqual([]);
});
