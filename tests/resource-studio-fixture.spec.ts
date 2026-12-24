import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { confirmCreatorFinalAction, openCreatorResult } from './helpers/confirm-reviewed-creation';

// Host journey for a resource workspace (REAPER Studio) against the TEST
// FIXTURE plugins in tests/fixtures/resource-studio/. Run only through
//
//   ./scripts/resource-studio-demo.sh test [--port PORT]
//
// which isolates HOME and ORI_DATA_DIR and installs both fixtures through the
// real plugin API. The fixture REAPER service answers from fixed data and reads
// no folder, so this proves Ori's side of the contract only: it is not
// candidate or real-reader evidence (checklist 5.1/5.2).
const ENABLED = process.env.ORI_RESOURCE_STUDIO_FIXTURES === '1';
const SANDBOX = process.env.ORI_RESOURCE_STUDIO_SANDBOX || '';
const SHOTS = 'test-results/resource-studio-fixture';
const HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };
const STUDIO_BLUEPRINT = 'plugin:reaper-plugin:reaper-studio';
let homeID = '';
let homeSlug = '';
let studioID = '';
let studioSlug = '';
let createPayload: Record<string, unknown> = {};

test.describe.configure({ mode: 'serial' });
test.skip(!ENABLED, 'requires scripts/resource-studio-demo.sh test');

async function json(response: Awaited<ReturnType<APIRequestContext['get']>>) {
  const text = await response.text();
  expect(response.ok(), text).toBeTruthy();
  const body = JSON.parse(text);
  return body?.data ?? body;
}

async function evidence(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function studioSummary(request: APIRequestContext) {
  const body = await json(
    await request.get(`/api/workspaces/${homeID}/assistant-program/resource-workspaces`)
  );
  expect(body.resource_workspaces).toHaveLength(1);
  return body.resource_workspaces[0];
}

async function openCatalog(page: Page) {
  await page.goto(`/workspaces/${studioSlug}/catalog`);
  await expect(page.locator('#resourceCatalogContent')).toBeVisible();
}

async function openTab(page: Page, label: RegExp) {
  await page.locator('#resourceCatalogTabs').getByRole('tab', { name: label }).click();
}

test('a fresh Home offers REAPER Studio and reads nothing', async ({ page, request }) => {
  // A fresh profile opens onboarding over every page; this suite is not about it.
  await json(await request.post('/api/onboarding/skip', { headers: HEADERS }));
  const templates = (await json(await request.get('/api/workspaces/group-templates')))
    .group_templates;
  const music = templates.filter(
    (entry: { provider?: { plugin_id: string } }) =>
      entry.provider?.plugin_id === 'music-project-management'
  );
  expect(music, JSON.stringify(templates)).toHaveLength(1);
  const body = { group_template_id: music[0].id, revision: music[0].revision, name: 'Music Home' };
  const review = (
    await json(
      await request.post('/api/workspaces/group-templates/review', { data: body, headers: HEADERS })
    )
  ).group_template_review;
  const created = await json(
    await request.post('/api/workspaces/group-templates/commit', {
      data: {
        ...body,
        group_review_token: review.review_token,
        idempotency_key: `resource-studio-${Date.now()}`
      },
      headers: HEADERS
    })
  );
  homeID = created.group_template.home_workspace_id;
  const folders = (await json(await request.get('/api/workspaces'))).folders;
  homeSlug = folders.find((folder: { id: string }) => folder.id === homeID).folder_slug;

  expect(await studioSummary(request)).toMatchObject({
    state: 'not_created',
    attachment: { provider_plugin_id: 'reaper-plugin', label: 'REAPER Studio' }
  });
  await page.goto(`/workspaces/${homeSlug}/assistant`);
  const card = page.locator('#homeResourceWorkspaces');
  await expect(card).toBeVisible();
  await expect(card).toContainText('Nothing is read until you inspect it.');
  const setUp = card.getByRole('link', { name: 'Set up REAPER Studio' });
  const href = new URL(String(await setUp.getAttribute('href')), 'http://ori.local');
  expect(Object.fromEntries(href.searchParams)).toEqual({
    create: '1',
    blueprint: STUDIO_BLUEPRINT,
    parent: homeID
  });
  await card.screenshot({ path: `${SHOTS}/01-home-card.png` });
});

test('Set up creates the one Studio under the Home', async ({ page, request }) => {
  await page.goto(`/workspaces/${homeSlug}/assistant`);
  await page
    .locator('#homeResourceWorkspaces')
    .getByRole('link', { name: 'Set up REAPER Studio' })
    .click();
  const creator = page.locator('#addFolderModal');
  await expect(creator).toBeVisible();
  await expect(creator).toContainText('REAPER Studio');
  await creator.locator('#wizardNextBtn').click();
  const destination = creator.locator('#workspaceGroupDestinationCard');
  await expect(destination).toContainText('Music Home');
  await expect(destination).toContainText('Existing verified group');
  await creator.locator('#wizardNextBtn').click();
  await expect(creator.locator('#wizardStep3')).toBeVisible();

  // The Home's required coordinator and the Studio's one role.
  await creator
    .getByRole('button', { name: 'Set up Music Portfolio Manager', exact: true })
    .click();
  await page.getByRole('button', { name: 'Create and fill group role' }).click();
  await expect(page.locator('#addFolderModal')).toBeVisible();
  const role = 'REAPER Studio Assistant';
  await creator.getByRole('button', { name: `Create an agent for ${role}` }).click();
  await expect(page.locator('#addAgentModal')).toBeVisible();
  await page.locator('[data-agent-create-field="name"]').fill(`${role} ${Date.now()}`);
  await page.locator('#createAgentBtn').click();
  await expect(page.locator('#addAgentModal')).toBeHidden();

  await creator.locator('#wizardNextBtn').click();
  await expect(creator.locator('#workspaceReviewSummary')).toContainText('REAPER Studio');
  await evidence(page, '02-create-review');
  const commit = page.waitForResponse(
    response =>
      new URL(response.url()).pathname === '/api/workspaces' &&
      response.request().method() === 'POST' &&
      Boolean(response.request().postDataJSON()?.group_review_token)
  );
  await confirmCreatorFinalAction(page);
  const committed = await commit;
  expect(committed.ok(), await committed.text()).toBeTruthy();
  createPayload = committed.request().postDataJSON();
  const created = await committed.json();
  studioID = created.folder.id;
  await openCreatorResult(page);
  await page.waitForURL(url => /^\/workspaces\/[^/]+$/.test(url.pathname));

  const studio = await json(await request.get(`/api/workspaces/${studioID}`));
  expect(studio.parent_id).toBe(homeID);
  studioSlug = studio.folder_slug;
  expect(await studioSummary(request)).toMatchObject({
    state: 'available',
    workspace: { id: studioID }
  });
  // The Studio is not a song: the Home's projects and portfolio leave it out.
  const program = await json(await request.get(`/api/workspaces/${homeID}/assistant-program`));
  expect(JSON.stringify(program.projects || [])).not.toContain(studioID);
  expect(JSON.stringify(program.portfolio || [])).not.toContain(studioID);

  // A second request for the same Home is answered with the existing Studio.
  // The team plan names the existing Studio, and a stale Set up link opens
  // it instead of asking for a team for a second one.
  const plan = await json(
    await request.post('/api/workspaces/template-agent-plan', {
      data: { template_id: STUDIO_BLUEPRINT },
      headers: HEADERS
    })
  );
  expect(plan.group_requirement).toMatchObject({
    state: 'resource_workspace_exists',
    existing_workspace_id: studioID
  });
  await page.goto(`/?create=1&blueprint=${encodeURIComponent(STUDIO_BLUEPRINT)}&parent=${homeID}`);
  await page.waitForURL(url => url.pathname === `/workspaces/${studioSlug}`);
  // The create request itself is refused the same way.
  const { group_review_token: _token, idempotency_key: _key, ...again } = createPayload;
  const replay = await request.post('/api/workspaces', {
    data: { ...again, idempotency_key: `second-${Date.now()}` },
    headers: HEADERS
  });
  expect(replay.status(), await replay.text()).toBe(409);

  await page.goto(`/workspaces/${homeSlug}/assistant`);
  const card = page.locator('#homeResourceWorkspaces');
  await expect(card.getByRole('link', { name: 'Open REAPER Studio' })).toHaveAttribute(
    'href',
    `/workspaces/${studioSlug}/catalog`
  );
  await expect(card.getByRole('link', { name: 'Set up REAPER Studio' })).toHaveCount(0);
  await expect(card).toContainText('Templates: Not inspected');
  await card.screenshot({ path: `${SHOTS}/03-home-card-created.png` });
});

test('approved sources are inspected once and browsed by category', async ({ page, request }) => {
  await openCatalog(page);
  await expect(page.locator('#resourceCatalogEmpty')).toHaveText(
    'Not inspected yet. Nothing is read until you review its sources.'
  );
  const catalogURL = `/api/workspaces/${studioID}/resource-catalog`;
  expect((await json(await request.get(catalogURL))).revision).toBe(0);

  await page
    .locator('#resourceCatalogActions')
    .getByRole('button', { name: 'Inspect resources' })
    .click();
  const dialog = page.locator('#resourceCatalogReview');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.resource-catalog-review-source')).toHaveCount(5);
  await expect(dialog).toContainText('There is no Ori script library on this computer yet.');
  await expect(dialog).toContainText('REAPER application · Needs the application open');
  await dialog.screenshot({ path: `${SHOTS}/04-review.png` });
  await page.locator('#resourceCatalogReviewCommit').click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('#resourceCatalogActions').getByRole('button', { name: 'Refresh' })
  ).toBeVisible({
    timeout: 30_000
  });

  await openTab(page, /Templates/);
  const rows = page.locator('#resourceCatalogList .resource-catalog-row');
  await expect(rows).toHaveCount(4);
  // The two "Vocals" project templates are told apart by their identity.
  await expect(page.locator('#resourceCatalogList')).toContainText(
    'Project template · Project templates · Band/Vocals.RPP'
  );
  await expect(page.locator('#resourceCatalogList')).toContainText(
    'Project template · Project templates · Vocals.RPP'
  );
  await expect(page.locator('#resourceCatalogSources')).toContainText(
    '3 found · 1 skipped: 1 registered from outside the folder'
  );
  await evidence(page, '05-templates');

  await openTab(page, /Scripts/);
  await expect(rows).toHaveCount(3);
  await expect(page.locator('#resourceCatalogList')).toContainText('Script · REAPER Scripts · Lua');
  await openTab(page, /Audio Plugins/);
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#resourceCatalogEmpty')).toHaveText(
    'Nothing could be read. REAPER plugin list: Needs the application open. Refresh once that changes.'
  );
  await expect(page.locator('#resourceCatalogEmpty')).not.toContainText(/install/i);
  await evidence(page, '06-audio-plugins');

  const summary = await studioSummary(request);
  const counts = Object.fromEntries(
    summary.catalog.categories.map((category: { id: string; present: number }) => [
      category.id,
      category.present
    ])
  );
  expect(counts).toEqual({ templates: 4, scripts: 3, audio_plugins: 0 });
});

test('the owner’s notes persist and are searchable', async ({ page }) => {
  await openCatalog(page);
  await openTab(page, /Templates/);
  await page
    .locator('#resourceCatalogList .resource-catalog-row', { hasText: 'Band/Vocals.RPP' })
    .click();
  const detail = page.locator('#resourceCatalogDetail');
  await expect(detail).toContainText('Identity: Band/Vocals.RPP');
  await expect(detail).toContainText(
    'Listed means seen during inspection. It does not mean licensed, loaded, working or tested.'
  );
  await expect(
    page.locator('#resourceCatalogList .resource-catalog-row[aria-current="true"]')
  ).toContainText('Band/Vocals.RPP');
  await detail.getByLabel('Favorite').check();
  await detail.getByLabel('Tags, separated by commas').fill('lead, band');
  await detail.getByLabel('Note').fill('Main band vocal setup.');
  await detail.getByRole('button', { name: 'Save notes' }).click();
  await expect(detail).toContainText('Saved.');

  await page.reload();
  await expect(page.locator('#resourceCatalogContent')).toBeVisible();
  await openTab(page, /Templates/);
  await page.locator('#resourceCatalogSearch').fill('band vocal');
  await page.locator('#resourceCatalogSearch').press('Enter');
  await expect(page.locator('#resourceCatalogList .resource-catalog-row')).toHaveCount(1);
  await expect(page.locator('#resourceCatalogList')).toContainText('★ Vocals');
  await evidence(page, '07-notes-search');
});

test('the owner adds a folder of their own, approves it, and removes it', async ({ page }) => {
  // A real folder in the sandbox HOME: the server checks the typed path.
  expect(basename(SANDBOX)).toMatch(/^ori-demo\./);
  mkdirSync(join(SANDBOX, 'Music', 'Templates Archive'), { recursive: true });
  await openCatalog(page);
  await page.getByRole('button', { name: 'Add a folder' }).click();
  const dialog = page.locator('#resourceCatalogFolder');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Templates')).toBeChecked();
  await dialog.getByLabel('Folder path').fill('/');
  await dialog.getByRole('button', { name: 'Add folder' }).click();
  await expect(page.locator('#resourceCatalogFolderError')).not.toBeEmpty();
  await expect(dialog).toBeVisible();
  await dialog.screenshot({ path: `${SHOTS}/08a-folder-refused.png` });

  await dialog.getByLabel('Folder path').fill('~/Music/Templates Archive');
  await dialog.getByRole('button', { name: 'Add folder' }).click();
  // Nothing is read until the folder is approved: the review opens next.
  const review = page.locator('#resourceCatalogReview');
  await expect(review).toBeVisible();
  await expect(review).toContainText('Templates: Templates Archive · ~/Music/Templates Archive');
  await review.screenshot({ path: `${SHOTS}/08b-folder-review.png` });
  await page.locator('#resourceCatalogReviewCommit').click();
  await expect(review).toBeHidden();
  await expect(
    page.locator('#resourceCatalogActions').getByRole('button', { name: 'Refresh' })
  ).toBeVisible({ timeout: 30_000 });
  await openTab(page, /Templates/);
  const folderRow = page.locator('#resourceCatalogList .resource-catalog-row', {
    hasText: 'Folder session'
  });
  await expect(folderRow).toContainText('Project template · Templates Archive');
  await evidence(page, '08c-folder-read');

  const source = page.locator('#resourceCatalogSources li', { hasText: 'Templates Archive' });
  await source.getByRole('button', { name: 'Remove folder' }).click();
  const remove = page.locator('#resourceCatalogRemoveFolder');
  await expect(remove).toContainText('Nothing in the folder changes.');
  await page.locator('#resourceCatalogRemoveFolderCommit').click();
  await expect(remove).toBeHidden();
  await expect(source).toContainText('Access withdrawn');
  await expect(source.getByRole('button')).toHaveCount(0);
  await expect(folderRow).toContainText('Access withdrawn');
});

test('withdrawing one source keeps its history and drops it from the Home', async ({
  page,
  request
}) => {
  await openCatalog(page);
  const source = page.locator('#resourceCatalogSources li', { hasText: 'Track templates' });
  await source.getByRole('button', { name: 'Withdraw access' }).click();
  const dialog = page.locator('#resourceCatalogWithdraw');
  await expect(dialog).toContainText('Nothing in the folder changes.');
  await page.locator('#resourceCatalogWithdrawCommit').click();
  await expect(dialog).toBeHidden();
  await expect(source).toContainText('Access withdrawn');
  await openTab(page, /Templates/);
  await expect(
    page.locator('#resourceCatalogList .resource-catalog-row', { hasText: 'Lead vocal chain' })
  ).toContainText('Access withdrawn');
  await evidence(page, '08-withdrawn');
  const templates = (await studioSummary(request)).catalog.categories.find(
    (category: { id: string }) => category.id === 'templates'
  );
  expect(templates.present).toBe(3);
});

test('switching the provider off keeps the catalog and notes readable', async ({
  page,
  request
}) => {
  await json(await request.post('/api/plugins/reaper-plugin/disable', { headers: HEADERS }));
  try {
    expect(await studioSummary(request)).toMatchObject({ state: 'provider_disabled' });
    await openCatalog(page);
    await expect(page.locator('#resourceCatalogProvider')).toContainText('switched off');
    await expect(page.locator('#resourceCatalogActions button')).toHaveCount(0);
    await openTab(page, /Templates/);
    await expect(page.locator('#resourceCatalogList')).toContainText('★ Vocals');
    await evidence(page, '09-provider-off');
  } finally {
    await json(await request.post('/api/plugins/reaper-plugin/enable', { headers: HEADERS }));
  }
  await openCatalog(page);
  await expect(
    page.locator('#resourceCatalogActions').getByRole('button', { name: 'Refresh' })
  ).toBeVisible();
});

const POPUP_KEY = 'plugin:reaper-plugin:resource-catalog:main';

// studioFiles is every file in the Studio's own folder with its digest: the
// pop-up must leave nothing there.
function studioFiles() {
  const root = join(SANDBOX, 'workspace-staging');
  const folder = readdirSync(root, { recursive: true, withFileTypes: true }).find(
    entry => entry.isDirectory() && entry.name === studioSlug
  );
  expect(folder, `no folder named ${studioSlug}`).toBeTruthy();
  const studio = join(folder!.parentPath, folder!.name);
  return Object.fromEntries(
    readdirSync(studio, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')])
  );
}

// stagePopupRelease turns the installed source into its next release, which
// adds a pop-up and nothing else.
function stagePopupRelease() {
  const source = join(SANDBOX, 'plugin-source', 'reaper-plugin');
  const release = JSON.parse(
    readFileSync('tests/fixtures/resource-studio/reaper-studio-popup/release.json', 'utf8')
  );
  const manifestPath = join(source, '.ori-plugin', 'plugin.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.version = release.version;
  manifest.requires_host_features.push(release.host_feature);
  manifest.services[0].operations.push(...release.operations);
  manifest.resource_catalog_surface = release.resource_catalog_surface;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  const basePath = join(source, '.claude-plugin', 'plugin.json');
  const base = JSON.parse(readFileSync(basePath, 'utf8'));
  writeFileSync(basePath, JSON.stringify({ ...base, version: release.version }, null, 2));
  cpSync('tests/fixtures/resource-studio/reaper-studio-popup/ui', join(source, 'ui'), {
    recursive: true
  });
  copyFileSync(
    'internal/web/static/js/plugin/workspace-surface-sdk.js',
    join(source, 'ui', 'workspace-surface-sdk.js')
  );
}

test('a plugin update alone puts its pop-up on the Studio that was already there', async ({
  page,
  request
}) => {
  await openCatalog(page);
  const actions = page.locator('#resourceCatalogActions');
  const button = actions.getByRole('button', { name: 'Studio note' });
  await expect(actions.getByRole('button', { name: 'Refresh' })).toBeVisible();
  await expect(button).toHaveCount(0);
  const before = studioFiles();

  stagePopupRelease();
  const review = await json(
    await request.post('/api/plugins/reaper-plugin/update', {
      data: { confirm: false },
      headers: HEADERS
    })
  );
  expect(JSON.stringify(review.trust.Surfaces)).toContain('Studio note');
  await json(
    await request.post('/api/plugins/reaper-plugin/update', {
      data: { confirm: true },
      headers: HEADERS
    })
  );

  await openCatalog(page);
  await expect(button).toBeVisible();
  await expect(actions.getByRole('button').last()).toHaveText('Studio note');
  await evidence(page, '12-popup-button');
  await button.focus();
  await page.keyboard.press('Enter');
  const modal = page.locator('.workspace-surface-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('heading', { name: 'Studio note' })).toBeVisible();
  const frame = page.frameLocator('.workspace-surface-modal iframe');
  await expect(frame.locator('#project')).toHaveText('No project belongs to this workspace.');
  await frame.getByLabel('Note for every session').fill('Drums are green');
  await frame.getByRole('button', { name: 'Save' }).click();
  await expect(frame.locator('#status')).toHaveText('Saved.');
  await evidence(page, '13-popup-open');
  await frame.getByRole('button', { name: 'Ask for a catalog read' }).click();
  await expect(frame.locator('#status')).toContainText('Refused:');
  await modal.getByRole('button', { name: 'Close Studio note' }).last().focus();
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(button).toBeFocused();

  // It is the plugin's own file, and the Studio's folder is as it was.
  const note = join(SANDBOX, 'plugins', 'state', 'reaper-plugin', 'studio-note.json');
  expect(existsSync(note), dirname(note)).toBe(true);
  expect(studioFiles()).toEqual(before);

  // The pop-up belongs to the catalog page: not to the Base, nor to the Map.
  const home = await json(await request.get(`/api/workspaces/${homeID}/surfaces`));
  expect(JSON.stringify(home)).not.toContain(POPUP_KEY);
  const refused = await request.post(
    `/api/workspaces/${homeID}/surfaces/${encodeURIComponent(POPUP_KEY)}/sessions`,
    { headers: HEADERS }
  );
  expect(refused.status()).toBe(404);
  await page.goto(`/workspaces/${studioSlug}`);
  await expect(page.locator('[data-cmd-hq-station]').first()).toBeAttached({ timeout: 20_000 });
  await expect(page.locator(`[data-cmd-hq-station="${POPUP_KEY}"]`)).toHaveCount(0);
});

test('switching the plugin off takes its pop-up away and leaves the page', async ({
  page,
  request
}) => {
  await openCatalog(page);
  const actions = page.locator('#resourceCatalogActions');
  const button = actions.getByRole('button', { name: 'Studio note' });
  await button.click();
  const frame = page.frameLocator('.workspace-surface-modal iframe');
  await expect(frame.getByLabel('Note for every session')).toHaveValue('Drums are green');
  await json(await request.post('/api/plugins/reaper-plugin/disable', { headers: HEADERS }));
  try {
    await expect(page.locator('.workspace-surface-modal')).toHaveCount(0, { timeout: 20_000 });
    await expect(button).toHaveCount(0);
    await expect(page.locator('#resourceCatalogProvider')).toContainText('switched off');
    await openTab(page, /Templates/);
    await expect(page.locator('#resourceCatalogList')).toContainText('★ Vocals');
    await evidence(page, '14-popup-plugin-off');
  } finally {
    await json(await request.post('/api/plugins/reaper-plugin/enable', { headers: HEADERS }));
  }
  await openCatalog(page);
  await expect(button).toBeVisible();
});

test('the pop-up fits a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  await page
    .locator('#resourceCatalogActions')
    .getByRole('button', { name: 'Studio note' })
    .click();
  const panel = page.locator('.workspace-surface-panel');
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await evidence(page, '15-popup-narrow');
  await panel.getByRole('button', { name: 'Close Studio note' }).click();
  await expect(panel).toHaveCount(0);
});

test('the catalog fits a narrow screen and follows the dark theme', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openCatalog(page);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await page.locator('#resourceCatalogFavorites').boundingBox();
  expect(box?.width).toBeLessThan(24);
  await evidence(page, '10-narrow');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('#darkModeToggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  await evidence(page, '11-dark');
  await page.locator('#darkModeToggle').click();
});
