import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { looksModel } from './helpers/looks-model';

// LM_STUDIO_BASE_URL=http://127.0.0.1:8942/v1 ORI_DEMO_SPLIT_PROFILE=1 \
// ./scripts/e2e-fresh.sh --sandbox-env ORI_TEAM_SANDBOX tests/first-workspace-team.spec.ts
const sandbox = process.env.ORI_TEAM_SANDBOX;
const evidence = 'tasks/evidence-base-first-steps/teams';
const shot = (page: Page, name: string) => page.screenshot({ path: join(evidence, name + '.png') });
test.skip(!sandbox, 'Requires an isolated split profile');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 100000 });
let model: Awaited<ReturnType<typeof looksModel>>;
test.beforeAll(async ({ request, baseURL }) => {
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    'worktree=' + realpathSync('.')
  );
  const paths = await (await request.get('/api/settings/system-paths')).json();
  expect(paths.home_dir).toBe(join(root, 'home'));
  model = await looksModel(['stand-in-one']);
  await freshGuidedHQ(request);
});
test.afterAll(async () => {
  await model?.stop();
});

test('choose two Base managers after setting a model and leave Travel solo', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.locator('dialog.first-discovery');
  const list = async () =>
    (await (await request.get('/api/workspaces')).json()).workspaces.filter(
      (row: any) => row.shared_data?.interest_base_v1
    );
  const hires: string[] = [];
  const unexpected: string[] = [];
  page.on('request', r => {
    if (r.method() === 'PUT' && r.url().endsWith('/roles/group-manager'))
      hires.push(r.postDataJSON().name);
    if (r.method() !== 'POST') return;

    if (/\/(everyday-folders|interview\/save|welcome\/tickets|welcome\/plan)$/.test(r.url()))
      unexpected.push(r.url());
  });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Choose without scanning').click();
  for (const name of ['Collecting notes', 'Building software', 'Planning travel'])
    await panel.getByRole('checkbox', { name }).check();
  await button('Review 3 choices').click();
  await button('Create 3 Bases').click();
  await expect(panel).toContainText('Choose a default model', { timeout: 25000 });
  await shot(page, '01-solo');
  expect(hires).toEqual([]);
  const chosen = await request.post('/api/settings/system-model', {
    data: { provider: 'lmstudio', model: 'stand-in-one' }
  });
  expect(chosen.ok(), await chosen.text()).toBeTruthy();
  await button('Check again').click();
  await expect(panel).toContainText('3 of 3 selected');
  const notesName = panel.getByRole('textbox', { name: 'Base manager · Personal Knowledge name' });
  const softwareName = panel.getByRole('textbox', {
    name: 'Base manager · Software Development name'
  });
  await expect(notesName).toHaveValue('Olive');
  await expect(softwareName).toHaveValue('Ada');
  const roles = (await (await request.get('/api/workspace-team-options')).json()).discovery_roles;
  expect(roles.finance.name).toBe('Quinn');
  expect(roles.corpus.name).toBe('Iris');
  const defaults = Object.values(roles).map((role: any) => role.name.toLowerCase());
  expect(new Set([...defaults, 'luna', 'arthur', 'finn']).size).toBe(defaults.length + 3);
  await shot(page, '02-team');
  await notesName.click();
  await notesName.fill(' ada ');
  await expect(button('Hire 3 managers')).toBeDisabled();
  await expect(softwareName).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await shot(page, '16-duplicate-name');
  await notesName.fill('');
  await expect(panel).toContainText('Enter a manager name');
  await notesName.fill('River');
  await expect(button('Hire 3 managers')).toBeEnabled();
  await button('I’ll decide later').click();
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(notesName).toHaveValue('River');
  await button('Clear all').click();
  await expect(button('Hire managers')).toBeDisabled();
  await button('Select all').click();
  await page.setViewportSize({ width: 375, height: 720 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await panel.getByRole('checkbox', { name: /Rowan/ }).uncheck();
  await expect(panel).toContainText('2 of 3 selected');
  await notesName.fill('  River  ');
  await notesName.press('Tab');
  await expect(button('Hire 2 managers')).toBeEnabled();
  await shot(page, '03-team-mobile-dark');
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
  expect(
    await page.evaluate(async () =>
      (
        await (window as any).axe.run('.first-discovery', {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
        })
      ).violations.map((v: any) => v.id)
    )
  ).toEqual([]);
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'light'));
  await page.setViewportSize({ width: 1366, height: 900 });
  await button('Hire 2 managers').click();
  await expect(panel).toContainText('2 managers joined');
  await expect(panel.getByRole('radio')).toHaveCount(4);
  await shot(page, '06-style');
  await panel.getByRole('button', { name: 'Back' }).click();
  await expect(panel.getByText('Hired', { exact: true })).toHaveCount(2);
  await expect(panel.getByRole('checkbox')).toHaveCount(1);
  await expect(panel.getByRole('textbox')).toHaveCount(1);
  await button('I’ll decide later').click();
  await button('Skip for now').click();
  await expect(page.locator('.first-start')).toHaveCount(3);
  await shot(page, '07-handoff');
  expect(hires).toEqual(['River', 'Ada']);
  const rows = await list();
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    expect(row.agent_count).toBe(row.name === 'Travel' ? 0 : 1);
    expect(row.open_task_count).toBe(0);
    expect(row.directory_references).toHaveLength(1);
  }
  expect(unexpected).toEqual([]);
  await page.locator('.first-start').filter({ hasText: 'Personal Knowledge' }).click();
  await expect(page.locator('.interest-base')).toBeVisible();
  await expect(page.locator('dialog.journey-sheet[open]')).toHaveCount(0);
});

test('an interrupted batch retries only open roles and respects reduced motion', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const panel = page.locator('dialog.first-discovery');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const submitted: string[] = [];
  await page.route('**/roles/group-manager', async route => {
    const name = route.request().postDataJSON().name;
    submitted.push(name);
    if (name === 'Piper' && submitted.length === 2)
      return route.fulfill({ status: 409, json: { error: 'Review this role again' } });
    if (name === 'Theo') {
      await route.fetch();
      return route.abort();
    }
    await route.continue();
  });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Choose without scanning').click();
  for (const name of ['Collecting notes', 'Learning a skill', 'Writing'])
    await panel.getByRole('checkbox', { name }).check();
  await button('Review 3 choices').click();
  await expect(panel).toContainText('Already on your map');
  await button('Create 2 Bases').click();
  await button('Hire 2 managers').click();
  await expect(panel).toContainText('Review this role again');
  await expect(panel.getByRole('checkbox')).toHaveCount(1);
  await expect(panel).toContainText('Joined Learning');
  await expect(page.locator('.everyday-walker')).toHaveCount(0);
  await shot(page, '14-partial');
  await button('Hire Piper').click();
  await expect(panel).toContainText('2 managers joined');
  expect(submitted).toEqual(['Theo', 'Piper', 'Piper']);
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  for (const name of ['Learning', 'Writing'])
    expect(list.find((ws: any) => ws.name === name)).toMatchObject({
      agent_count: 1,
      open_task_count: 0
    });
});

test('custom workspaces have distinct proposals and can stay solo', async ({ page, request }) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const panel = page.locator('dialog.first-discovery');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Choose without scanning').click();
  for (const name of ['Woodworking', 'Gardening']) {
    await button('+ Add your own').click();
    await panel.getByLabel('Another activity').fill(name);
    await panel.getByRole('button', { name: 'Add', exact: true }).click();
  }
  await button('Review 2 choices').click();
  await button('Create 2 Bases').click();
  await expect(panel.getByRole('checkbox', { name: /Sam · .*Woodworking/ })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /Sam 2 · .*Gardening/ })).toBeChecked();
  const gardening = panel.getByRole('textbox', { name: /Gardening/ });
  await gardening.fill('RIVER');
  await expect(panel).toContainText('That name is already in use.');
  await expect(button('Hire 2 managers')).toBeDisabled();
  await panel.getByRole('checkbox', { name: /Gardening/ }).uncheck();
  await expect(button('Hire Sam')).toBeEnabled();
  await expect(gardening).toHaveValue('RIVER');
  await button('I’ll decide later').click();
  await button('Skip for now').click();
  await expect(page.locator('.first-start')).toHaveCount(2);
  await page.getByText('Other ways to start').click();
  await expect(button('Organize my files')).toBeVisible();
  const list = (await (await request.get('/api/workspaces')).json()).workspaces;
  for (const name of ['Woodworking', 'Gardening'])
    expect(list.find((ws: any) => ws.name === name)).toMatchObject({
      agent_count: 0,
      open_task_count: 0
    });
});

test('reload between creations keeps the first workspace and a name collision can be resolved', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const panel = page.locator('dialog.first-discovery');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?view=map');
  await button('First steps').click();
  await button('Choose without scanning').click();
  for (const name of ['Doing research', 'Managing money'])
    await panel.getByRole('checkbox', { name }).check();
  let entered!: () => void;
  const second = new Promise<void>(resolve => {
    entered = resolve;
  });
  let release!: () => void;
  const wait = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route('**/api/workspaces/create-operations', async route => {
    if (route.request().postDataJSON().request.name !== 'Personal Finance') return route.continue();
    entered();
    await wait;
    await route.abort().catch(() => {});
  });
  await button('Review 2 choices').click();
  await button('Create 2 Bases').click();
  await second;
  await page.reload();
  release();
  await button('First steps').click();
  await expect(panel).toContainText('Saved · Base');
  await expect(panel).toContainText('Pending');
  await button('Leave out Personal Finance').click();
  await button('Meet your team').click();
  await expect(panel.getByRole('checkbox')).toHaveCount(1);
  await expect(button('Hire Iris')).toBeEnabled();
  const taken = await request.post('/api/agents', {
    data: {
      name: 'Iris',
      model: 'stand-in-one',
      llm_provider: 'lmstudio',
      system_prompt: 'Existing agent'
    }
  });
  expect(taken.ok(), await taken.text()).toBeTruthy();
  await button('Hire Iris').click();
  await expect(button('Use Iris 2')).toBeVisible();
  await expect(panel).not.toContainText('Check Overview');
  await shot(page, '15-collision');
  await page.reload();
  await button('First steps').click();
  await expect(button('Hire manager')).toBeDisabled();
  await expect(panel).not.toContainText('Retry to finish');
  await button('Use Iris 2').click();
  await expect(panel.getByRole('textbox')).toHaveValue('Iris 2');
  await button('Hire Iris 2').click();
  await expect(panel).toContainText('One manager joined');
  await button('Skip for now').click();
  await expect(page.locator('.first-start')).toHaveCount(1);
  await expect(page.locator('.first-start')).toContainText('Research');
});
test('older onboarding receipts still open focus and a later manager hire', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const sheet = page.locator('dialog.journey-sheet[open]');
  const status = page.locator('[data-creation-map-status]');
  const list = async () =>
    (await (await request.get('/api/workspaces')).json()).workspaces.filter(
      (row: any) => row.shared_data?.discovery_interest
    );
  const hires: string[] = [];
  const unexpected: string[] = [];
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    if (r.url().endsWith('/welcome/manager')) hires.push(r.postDataJSON().choice.name);
    if (/\/(everyday-folders|interview\/save|welcome\/tickets|welcome\/plan)$/.test(r.url()))
      unexpected.push(r.url());
  });
  await page.goto('/?view=map');
  // Reproduce an older tab with genuine, reviewed workspace receipts.
  await page.evaluate(async () => {
    const module = (name: string) => import('/js/modules/' + name + '.js');
    const { reviewName } = await module('blank-workspace');
    const { confirmCreationOperation, releaseCreationReference } = await module(
      'workspace-creation-operation'
    );
    const { firstTeam } = await module('first-team');
    const hq = (await (await fetch('/api/personal-hq/status')).json()).status.workspace.id;
    for (const [name, interest] of [
      ['Old notes', 'notes'],
      ['Travel journal', 'travel']
    ]) {
      const ref = await reviewName(name, crypto.randomUUID(), null, false, false, '', interest);
      const outcome = await confirmCreationOperation(fetch, localStorage, ref);
      if (outcome.state !== 'complete') throw Error('Could not prepare prior workspace');
      firstTeam(hq).save('team', [
        { id: outcome.result.folder.id, operation: ref.id, digest: ref.digest }
      ]);
      releaseCreationReference(localStorage, ref);
    }
  });
  await page.reload();
  await button('First steps').click();
  const panel = page.locator('dialog.first-discovery');
  await panel.getByRole('textbox', { name: 'Knowledge Manager name' }).fill('Sage');
  await panel.getByRole('checkbox', { name: /Rowan/ }).uncheck();
  await button('Hire Sage').click();
  await expect(panel).toContainText('One manager joined', { timeout: 20000 });
  await button('Skip for now').click();
  await page.locator('.first-start').filter({ hasText: 'Meet Sage' }).click();
  await expect(sheet).toContainText('Let’s make your notes useful');
  await expect(sheet).toContainText('Sage · Knowledge Manager');
  await shot(page, '08-focus');
  await sheet.getByRole('checkbox', { name: 'Connect related notes' }).check();
  await sheet.getByRole('checkbox', { name: 'Capture ideas' }).check();
  await button('Review focus').click();
  await shot(page, '09-review');
  const notes = async () => (await list()).find((r: any) => r.name === 'Old notes');
  expect((await notes()).shared_data.workspace_focus).toBeUndefined();
  await button('Save focus').click();
  const welcome = page.locator('.journey-welcome');
  await expect(welcome).toContainText('Ash · Notes Librarian');
  await shot(page, '10-saved');
  expect((await notes()).agent_count).toBe(1);
  await button('Edit focus').click();
  await sheet.getByRole('checkbox', { name: 'Connect related notes' }).uncheck();
  await button('Review focus').click();
  await button('Save focus').click();
  await expect(welcome).toContainText('Ash · Notes Librarian');
  await button('Review specialist').click();
  await expect(sheet).toContainText('No ticket');
  await shot(page, '11-specialist');
  await button('Hire specialist').click();
  await expect(sheet).toHaveCount(0);
  await expect(welcome).toContainText('Your focus · Capture ideas');
  expect(await notes()).toMatchObject({
    agent_count: 2,
    open_task_count: 0,
    shared_data: { workspace_focus: ['Capture ideas'] }
  });
  for (const row of await list())
    if (row.name !== 'Old notes') expect(row.shared_data.workspace_focus).toBeUndefined();
  expect(unexpected).toEqual([]);
  await page.goto('/?view=map');
  await button('First steps').click();
  await page.locator('.first-start').filter({ hasText: 'Open solo' }).click();
  await button('Meet a manager').click();
  await expect(sheet.locator('input')).toHaveValue('Rowan');
  await page.setViewportSize({ width: 390, height: 800 });
  await button('Hire manager').click();
  await expect(status).toContainText('1 of 1 · Rowan', { timeout: 15000 });
  await shot(page, '12-walk-later-mobile');
  await page.keyboard.press('Escape');
  await expect(sheet).toContainText('Where to next?');
  await shot(page, '13-focus-mobile');
  await button('Skip for now').click();
  await expect(welcome).toContainText('Travel');
  await page.goto('/?view=map');
  await button('First steps').click();
  const travel = page.locator('.first-start').filter({ hasText: 'Travel' });
  await expect(travel).toContainText('Open');
  await travel.click();
  await expect(button('Meet Rowan')).toBeVisible();
  await expect(sheet).toHaveCount(0);
  expect(hires).toEqual(['Sage', 'Rowan']);
  expect(unexpected).toEqual([]);
});
