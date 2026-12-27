import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, realpathSync } from 'node:fs';
import { client, sandboxHome } from './helpers/music-shortlist-base';
import {
  stageReviewedFolderPackages,
  music016StudioQuestions
} from './helpers/reviewed-folder-packages';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_INTEREST_BASE_DEMO;
test.skip(!sandbox, 'Use an isolated wt demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 90000 });
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: 'tasks/evidence-interest-bases/' + name + '.png',
    animations: 'disabled'
  });

test.beforeEach(async ({ request, page, baseURL }) => {
  expect(new URL(baseURL!).hostname).toMatch(/^(localhost|127\.0\.0\.1)$/);
  expect(realpathSync(sandbox!)).toMatch(/\/ori-demo\.[^/]+$/);
  const home = await sandboxHome(request, sandbox!);
  const { get, post } = client(request);
  const root = (await get('/api/settings/workspace-root')).default_workspace_root;
  expect(root).toBe(home + '/Ori Workspaces');
  await post('/api/onboarding/skip', {});
  await post('/api/settings/workspace-root', { workspace_root: root });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function reopen(page: Page, id: string) {
  await page.goto('/?view=tree');
  await page.locator('[data-tree-row="' + id + '"]').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Open group', exact: true }).press('Enter');
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id);
}

const basePanel = (page: Page) => page.locator('.interest-base');
const hireManager = (page: Page) =>
  basePanel(page).getByRole('button', { name: 'Hire a manager', exact: true });
const collection = (page: Page) => page.locator('dialog.music-collected[open]');
const projects = (page: Page) => page.locator('.ws-cmd-linked-workspaces');

async function addTravel(page: Page) {
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'Add Base', exact: true }).click();
  const form = page.locator('#addBaseDialog');
  await form.getByRole('button', { name: 'Travel' }).click();
  await form.getByRole('button', { name: 'Create Base' }).click();
  await expect(page).toHaveURL(/\/workspaces\/travel\?/);
  await expect(basePanel(page)).toContainText('Ideas & references (0)');
  await expect(projects(page)).toContainText('No projects yet');
  await expect(hireManager(page)).toBeInViewport();
  await shot(page, '05-empty');
  return (await page.locator('body').getAttribute('data-interest-base'))!;
}

async function collect(page: Page) {
  const panel = basePanel(page);
  const sheet = collection(page);
  await panel.getByRole('button', { name: 'Save link' }).press('Enter');
  await expect(sheet.getByLabel('Web address')).toBeFocused();
  await sheet.getByLabel('Web address').fill('http://localhost/private');
  await sheet.getByLabel('Title').fill('Ferry timetable');
  const save = sheet.getByRole('button', { name: 'Save reference' });
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('public web address');
  await sheet.getByLabel('Web address').fill('https://example.com/ferry');
  await expect(sheet.getByRole('alert')).toBeEmpty();
  await sheet.getByLabel('What to remember').fill('Last boat leaves at six.');
  await shot(page, '06-link');
  await page.route(
    '**/assistant-program/collected',
    async route => {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort();
    },
    { times: 1 }
  );
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('could not confirm');
  await save.press('Enter');
  const link = panel.getByRole('button', { name: /Ferry timetable/ });
  await expect(link).toBeFocused();
  await panel.getByRole('button', { name: 'Add idea' }).press('Enter');
  await expect(sheet.getByLabel('Title')).toBeFocused();
  await sheet.getByLabel('Title').fill('Walk the coast');
  await sheet.getByLabel('Idea (optional)').fill('A day on the island');
  await expect(sheet).not.toContainText(/song/i);
  await shot(page, '07-idea');
  await sheet.getByRole('button', { name: 'Save idea' }).press('Enter');
  await expect(panel.getByRole('button', { name: /Walk the coast/ })).toBeFocused();
  await expect(panel).toContainText('Ideas & references (2)');
  await link.press('Enter');
  await expect(sheet.getByRole('link', { name: 'https://example.com/ferry' })).toBeVisible();
  await expect(sheet).not.toContainText(/song/i);
  await shot(page, '08-saved-link');
  await page.keyboard.press('Escape');
  await expect(link).toBeFocused();
}

test('Travel keeps two private notes through retry and reload', async ({ page, request }) => {
  const { get } = client(request);
  const compare =
    process.env.ORI_INTEREST_WITH_MUSIC === '1' ? await existingDestinations(page, request) : null;
  const fetched: string[] = [];
  page.on('request', r => {
    if (r.url().startsWith('https://example.com/')) fetched.push(r.url());
  });
  const id = await addTravel(page);
  expect(id).toBeTruthy();
  if (compare) {
    const addExisting = projects(page).getByRole('button', { name: /Add existing/ });
    await addExisting.press('Enter');
    const picker = projects(page).getByLabel('Workspace to add');
    await expect(picker).toBeFocused();
    await expect(picker).toContainText('Sketchbook');
    await projects(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(picker).toBeHidden();
    await expect(addExisting).toBeFocused();
    await expect(projects(page)).toContainText('Projects (0)');
  }
  await collect(page);
  await page.reload();
  await reopen(page, id);
  await expect(basePanel(page)).toContainText('Ideas & references (2)');
  await expect(projects(page)).toContainText('Projects (0)');
  const api = '/api/workspaces/' + id;
  await expectManagerRequired(request, api);
  expect((await get(api + '/roles')).roles.filled_count).toBe(0);
  const { notes } = await get(api + '/notes');
  expect(notes).toHaveLength(2);
  for (const n of notes) expect(n.tags).toContain('owner-only');
  expect(fetched).toEqual([]);
  await shot(page, '09-collection');
  await page.route('**/assistant-program/collected?*', route => route.abort());
  await page.route('**/api/workspaces?tree=true', route => route.abort());
  await page.reload();
  await expect(basePanel(page)).toContainText('could not be read');
  await expect(projects(page)).toContainText('Projects are unavailable');
  await expect(projects(page)).not.toContainText('(0)');
  await shot(page, '10-offline');
  await page.unroute('**/assistant-program/collected?*');
  await page.unroute('**/api/workspaces?tree=true');
  await page.reload();
  await startTrip(page, request, id);
  expect(fetched).toEqual([]);
  if (compare) await compare();
});

async function startTrip(page: Page, request: APIRequestContext, id: string) {
  const { get } = client(request);
  const children = async () =>
    (await get('/api/workspaces')).folders.filter((w: any) => w.parent_id === id);
  const ideas = async () =>
    (await get('/api/workspaces/' + id + '/assistant-program/collected')).collected.items;
  const originals = await ideas();
  const start = basePanel(page).getByRole('button', { name: 'Start project' });
  const sheet = page.locator('dialog.music-project[open]');
  const link = sheet.getByLabel(/Ferry timetable/);
  const idea = sheet.getByLabel(/Walk the coast/);
  const next = sheet.getByRole('button', { name: 'Review choices' });
  const confirm = sheet.getByRole('button', { name: 'Create workspace' });
  const name = sheet.getByLabel('Workspace name');
  const goal = sheet.getByLabel('Goal (optional)');
  const review = async () => {
    await name.fill('Island trip');
    await goal.fill('Plan a day trip');
    await next.press('Enter');
    await expect(confirm).toBeVisible();
    await expect(sheet).toContainText('No source access');
    await expect(sheet).toContainText('No assistant');
    await expect(sheet).toContainText('Copies · 1');
    await expect(sheet).toContainText('Ferry timetable');
    await expect(sheet).not.toContainText('Walk the coast');
    await expect(sheet).toContainText('future assistants');
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await start.press('Enter');
  await expect(link).not.toBeChecked();
  await expect(idea).not.toBeChecked();
  await expect(sheet).toContainText('travel/sub-workspaces');
  await expect(sheet).not.toContainText(/song|shortlist/i);
  await name.fill('Island trip');
  await next.press('Enter');
  await expect(confirm).toBeVisible();
  await expect(sheet).toContainText('Copies · 0');
  await sheet.getByRole('button', { name: 'Back' }).press('Enter');
  await expect(name).toHaveValue('Island trip');
  await goal.press('Tab');
  await expect(idea).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Space');
  await expect
    .poll(async () =>
      link.evaluate(
        el =>
          el.getBoundingClientRect().bottom + 4 <=
          el.closest('dialog')!.querySelector('footer')!.getBoundingClientRect().top
      )
    )
    .toBeTruthy();
  await expect(link).toBeChecked();
  expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, '11-pick');
  await review();
  await shot(page, '12-review');
  await sheet.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(start).toBeFocused();
  expect(await children()).toEqual([]);
  await page.setViewportSize({ width: 1360, height: 900 });
  const saved = basePanel(page).getByRole('button', { name: /Ferry timetable/ });
  const fromSaved = async () => {
    await saved.press('Enter');
    await collection(page).getByRole('button', { name: 'Start project' }).press('Enter');
    await expect(link).toBeChecked();
    await expect(idea).not.toBeChecked();
  };
  await fromSaved();
  await link.uncheck();
  await expect(link).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(saved).toBeFocused();
  await fromSaved();
  await review();
  await shot(page, '13-confirm');
  expect(await children()).toEqual([]);
  await page.route(
    '**/assistant-program/project/confirm',
    async route => {
      const response = await route.fetch();
      expect(response.ok(), await response.text()).toBeTruthy();
      await route.abort();
    },
    { times: 1 }
  );
  await confirm.press('Enter');
  await expect(sheet.getByRole('alert')).toContainText('Retry');
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeVisible();
  await shot(page, '14-lost-reply');
  const after = await children();
  expect(after).toHaveLength(1);
  await page.reload();
  await start.press('Enter');
  await expect(sheet).toContainText('A confirmation was interrupted');
  await sheet.getByRole('button', { name: 'Retry' }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/island-trip/);
  const child = after[0];
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', child.id);
  await expect(page.locator('.ws-cmd-title h2')).toHaveText('Island trip');
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await shot(page, '15-trip');
  expect((await children()).map((w: any) => w.id)).toEqual([child.id]);
  const copies = (await get('/api/workspaces/' + child.id + '/notes')).notes;
  expect(copies.map((n: any) => n.name)).toEqual(['Ferry timetable']);
  expect(originals.map((n: any) => n.id)).not.toContain(copies[0].id);
  expect((await get('/api/notes/' + copies[0].id)).content).toBe(
    'https://example.com/ferry\n\nLast boat leaves at six.'
  );
  const home = await sandboxHome(request, sandbox!);
  const file = join(
    home,
    'Ori Workspaces',
    'travel',
    'sub-workspaces',
    'island-trip',
    'workspace.json'
  );
  const trip = JSON.parse(readFileSync(file, 'utf8'));
  expect(trip.mission).toBe('Plan a day trip');
  expect(trip.goal_first_run_pending).toBeFalsy();
  expect(trip.allow_native_mcp_cli).toBeFalsy();
  for (const key of [
    'directory_references',
    'agent_instances',
    'tasks',
    'scheduled_tasks',
    'mcp_bindings'
  ])
    expect(trip[key] || []).toHaveLength(0);
  await reopen(page, id);
  await expect(projects(page)).toContainText('Projects (1)');
  await expect(projects(page)).toContainText('Island trip');
  await expect(basePanel(page)).toContainText('Ideas & references (2)');
  expect(await ideas()).toEqual(originals);
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await shot(page, '16-originals');
}

async function expectManagerRequired(request: APIRequestContext, api: string) {
  const denied = await request.post(api + '/runs', {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    data: { profile_id: 'general', executor: { kind: 'ori_agent', ref: 'Other' }, prompt: 'hello' }
  });
  expect(denied.status()).toBe(409);
  expect(await denied.text()).toContain('Manager');
}

test('add a custom Base, cancel hiring, reopen solo and hire only on confirmation', async ({
  page,
  request
}) => {
  const { get } = client(request);
  const before = (await get('/api/workspaces')).folders;
  const name = 'Garden ' + randomUUID().slice(0, 6);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.goto('/?view=map');
  const add = page.getByRole('button', { name: 'Add Base', exact: true });
  await add.press('Enter');
  const dialog = page.locator('#addBaseDialog');
  const input = dialog.getByLabel('Base name');
  await expect(input).toBeFocused();
  for (const preset of ['Software Development', 'Writing', 'Travel']) {
    await dialog.getByRole('button', { name: preset }).press('Enter');
    await expect(input).toHaveValue(preset);
  }
  await shot(page, '01-presets');
  await input.press('Escape');
  await expect(add).toBeFocused();
  expect((await get('/api/workspaces')).folders).toEqual(before);
  await add.press('Enter');
  await input.fill(name);
  await input.press('Enter');
  const slug = name.toLowerCase().replace(' ', '-');
  await expect(page).toHaveURL(new RegExp('/workspaces/' + slug));
  const base = (await get('/api/workspaces')).folders.find((w: any) => w.name === name);
  const api = '/api/workspaces/' + base.id;
  await expect(page.locator('body')).toHaveAttribute('data-interest-base', base.id);
  expect((await get(api + '/roles')).roles.filled_count).toBe(0);
  await page.reload();
  await expect(page.locator('.ws-cmd-linked-workspaces h3')).toHaveText('Projects (0)');
  const hire = hireManager(page);
  await expect(hire).toBeInViewport();
  await expect(page.locator('.ws-cmd-overview [data-cmd-roster-offer]')).toHaveCount(1);
  const team = page.locator('.ws-cmd-team');
  await expect(team.getByRole('button', { name: /Use an agent you have/ })).toBeVisible();
  await expect(team.getByRole('button', { name: /Create an agent for/ })).toHaveCount(0);
  await shot(page, '02-solo');
  await hire.press('Enter');
  const review = page.getByRole('dialog', { name: 'Hire a manager' });
  await expect(review.locator('[data-agent-create-field="name"]')).toBeFocused();
  await expect(review).toContainText('Private ideas and project files stay separate.');
  await shot(page, '22-manager-review');
  await review.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(hire).toBeFocused();
  expect((await get(api + '/roles')).roles.filled_count).toBe(0);
  await expectManagerRequired(request, api);
  await page.setViewportSize({ width: 1360, height: 900 });
  await reopen(page, base.id);
  await expect(page.locator('.ws-cmd-linked-workspaces h3')).toHaveText('Projects (0)');
  await expect(page.locator('.ws-cmd-title h2')).toHaveText(name);
  await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  await expect(hire).toBeInViewport();
  await shot(page, '03-reopened');
  await hire.click();
  const confirm = review.getByRole('button', { name: 'Hire manager', exact: true });
  await expect(confirm).toBeVisible();
  // With connected providers but no default, the existing hire form requires
  // a model choice. This sets a default only in the disposable demo.
  if (await confirm.isDisabled()) {
    await review.locator('[data-agent-create-field="model"]').selectOption({ index: 1 });
  }
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(review).toBeHidden();
  await expect(hire).toHaveCount(0);
  const roster = (await get(api + '/roles')).roles;
  expect(roster.filled_count).toBe(1);
  const manager = roster.roles.find((r: any) => r.role_id === 'group-manager');
  expect(manager.state).toBe('filled');
  await page.reload();
  await expect(team).toContainText(manager.agent.name);
  await expect(basePanel(page)).toContainText('Ideas & references (0)');
  await expect(hire).toHaveCount(0);
  await shot(page, '23-manager-hired');
  await page.goto('/?view=map');
  await add.click();
  await input.fill(name);
  await input.press('Enter');
  await expect(dialog.getByRole('status')).toContainText('already in use');
  expect((await get('/api/workspaces')).folders).toHaveLength(before.length + 1);
  await shot(page, '04-collision');
});

// The full acceptance journey stages Ori's pinned packages in a fresh,
// disposable wt demo only. No host music folders, agents or model needed.
async function existingDestinations(page: Page, request: APIRequestContext) {
  test.setTimeout(240000);
  const { get, post } = client(request);
  const home = await sandboxHome(request, sandbox!);
  expect((await get('/api/workspaces')).folders).toHaveLength(0);
  expect(
    (await get('/api/personal-assistant')).personal_assistant.availability.model.available
  ).toBe(false);
  await stageReviewedFolderPackages(request);
  const group = (
    await post('/api/workspaces', { name: 'Writing', kind: 'group', unstaffed_group: true })
  ).folder;
  const ordinary = async () => {
    await page.goto('/workspaces/writing?mode=details');
    await expect(page.locator('#managerSetupAction')).toHaveText('Hire a group manager');
    await expect(basePanel(page)).toHaveCount(0);
    expect((await get('/api/workspaces/' + group.id + '/roles')).roles.filled_count).toBe(0);
  };
  await ordinary();
  await shot(page, '17-ordinary');
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'New Workspace', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Workspace', exact: true });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Sketchbook');
  await dialog.getByRole('button', { name: 'Create solo', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/workspaces\/sketchbook/);
  const solo = async () => {
    await expect(page.locator('.ws-cmd-title h2')).toHaveText('Sketchbook');
    await expect(page.locator('#managerSetupAction')).toHaveCount(0);
    await expect(basePanel(page)).toHaveCount(0);
    await expect(page.locator('.ws-cmd-topbar')).toHaveCSS('opacity', '1');
  };
  await solo();
  await shot(page, '18-direct');
  const templates = '/api/workspaces/group-templates';
  const template = (await get(templates)).group_templates.find(
    (t: any) => t.provider?.plugin_id === 'music-project-management'
  );
  expect(template).toBeTruthy();
  const input = {
    group_template_id: template.id,
    revision: template.revision,
    name: 'Music Production'
  };
  const review = await post(templates + '/review', input);
  const created = await post(templates + '/commit', {
    ...input,
    group_review_token: review.group_template_review.review_token,
    idempotency_key: 'interest-bases-music'
  });
  const id = created.group_template.home_workspace_id;
  const api = '/api/workspaces/' + id + '/assistant-program';
  expect((await get(api + '/profile')).studio_questions).toEqual(music016StudioQuestions);
  const musicHome = (await get('/api/workspaces')).folders.find((w: any) => w.id === id);
  const music = async () => {
    await page.goto('/workspaces/' + musicHome.folder_slug + '?mode=details');
    await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id);
    await expect(basePanel(page)).toHaveCount(0);
    await expect(page.locator('.music-base-shortlist')).toBeVisible();
    await expect(page.locator('.music-base-library')).toBeVisible();
  };
  await music();
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Song idea/ }).click();
  await collection(page).getByLabel('Working title').fill('Acoustic intro');
  await collection(page).getByRole('button', { name: 'Save idea' }).click();
  const intro = page.getByRole('button', { name: /Acoustic intro/ });
  await expect(intro).toBeVisible();
  await page.getByRole('button', { name: 'Set up my studio' }).first().press('Enter');
  const studio = page.locator('dialog.music-journey[open]');
  const step = await studio.locator('[aria-current=step]').innerText();
  await expect(
    studio.getByRole('heading', { name: /Start an empty song list|Which folders belong here/ })
  ).toBeVisible();
  await expect(studio.getByRole('button', { name: 'Finish later' })).toBeEnabled();
  await shot(page, '19-studio');
  await studio.getByRole('button', { name: 'Finish later' }).click();
  await expect(page.getByRole('button', { name: 'Continue setup' }).first()).toBeVisible();
  await page
    .locator('.music-base-shortlist')
    .getByRole('button', { name: 'Choose a project' })
    .click();
  const sheet = page.locator('dialog.music-project[open]');
  await sheet.getByRole('button', { name: 'Start from scratch' }).click();
  await sheet.getByLabel('Workspace name').fill('Unconfirmed song');
  await sheet.getByLabel(/Acoustic intro/).check();
  await sheet.getByRole('button', { name: 'Review choices' }).click();
  await expect(sheet.getByRole('button', { name: 'Create workspace' })).toBeVisible();
  await expect(sheet).toContainText('Copies · 1');
  await shot(page, '20-music-review');
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  const before = (await get('/api/workspaces')).folders;
  expect(before).toHaveLength(3);
  const state = async () => {
    const rows = (await get('/api/workspaces')).folders;
    return Promise.all(
      before.map(async (entry: any) => {
        const w = rows.find((r: any) => r.id === entry.id);
        expect(w.folder_slug).toBe(entry.folder_slug);
        const path = join(home, 'Ori Workspaces', w.folder_slug, 'workspace.json');
        const saved = JSON.parse(readFileSync(path, 'utf8'));
        expect(saved.id).toBe(w.id);
        // The ordinary group's initial file can omit the local default.
        // Compare the canonical SQLite owner before and after each visit.
        expect(saved.owner_user_id || 'local').toBe(w.owner_user_id);
        return {
          path: realpathSync(path),
          parent: w.parent_id,
          owner: w.owner_user_id,
          team: saved.agent_instances,
          directories: saved.directory_references,
          mcp: saved.mcp_bindings,
          access: saved.agent_mcp_access,
          native: saved.allow_native_mcp_cli,
          grants: saved.runtime_state?.grants,
          roles: (await get('/api/workspaces/' + w.id + '/roles')).roles
        };
      })
    );
  };
  const initial = await state();
  return async () => {
    await ordinary();
    await page.goto('/workspaces/sketchbook?mode=details');
    await solo();
    await music();
    await expect(intro).toBeVisible();
    await page.getByRole('button', { name: 'Continue setup' }).first().click();
    await expect(studio.locator('[aria-current=step]')).toHaveText(step, { useInnerText: true });
    await studio.getByRole('button', { name: 'Finish later' }).click();
    await expect(intro).toBeVisible();
    await shot(page, '21-music-again');
    expect(await state()).toEqual(initial);
    expect((await get('/api/workspaces')).folders).toHaveLength(5);
  };
}
