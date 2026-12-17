import { expect, test } from '@playwright/test';
import {
  attachPlacementFolder as attach,
  placementJSON as json
} from './helpers/assisted-workspace-placement';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  utimesSync
} from 'node:fs';
import { join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { goToFiles } from './helpers/home-destination';
import { installLocalCdn } from './helpers/offline-cdn';

// Real, no-provider host. Never fabricate create/grant/scan/layout responses.
// Recovery loses a REAL response; every successful operation and recovery
// read still uses the actual server. Use a FRESH ORI_DEMO_SPLIT_PROFILE=1
// scripts/demo-inbox-folder.sh sandbox, separate from its legacy
// serial compatibility story. No paid model or real user directory is used.
const profile = process.env.ORI_INBOX_SANDBOX || '';
const sandbox = join(profile, 'home');
test.skip(!profile, 'requires an isolated demo-inbox-folder.sh sandbox');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);
test.beforeEach(async ({ page }) => {
  page.setDefaultTimeout(15_000);
  await installLocalCdn(page);
});
const evidence = 'tasks/evidence-decouple-filing-infrastructure/placement';
// The saved agent the editing test assigns. The HQ the sandbox builds seeds no
// agent besides the assistant, so the suite makes its own, through the real API.
const savedAgent = 'Scribe';

test.beforeAll(async ({ request }) => {
  expect(realpathSync(sandbox).startsWith(realpathSync(tmpdir()) + sep)).toBeTruthy();
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(sandbox);
  expect(sandbox).toContain('ori-inbox-demo-');
  expect(realpathSync(join(sandbox, 'Downloads'))).toBe(join(realpathSync(sandbox), 'Downloads'));
  mkdirSync(evidence, { recursive: true });
  expect((await request.post('/api/onboarding/skip')).ok()).toBeTruthy();
  const readiness = await request.get('/api/workspaces/build-sessions/availability');
  expect(await readiness.json()).toMatchObject({ available: false, reason: 'no_model' });
  if (!(await request.get(`/api/agents/${savedAgent}/detail`)).ok()) {
    const created = await request.post('/api/agents', {
      data: {
        name: savedAgent,
        llm_provider: 'lmstudio',
        model: 'ori-synthetic-model',
        description: 'Keeps a short daily log',
        system_prompt: 'Keep this saved profile unchanged.'
      }
    });
    expect(created.ok(), await created.text()).toBeTruthy();
  }
});

test('suggested setup opens a canonical draft and cancellation creates no domain resources', async ({
  page
}) => {
  const before = await json(page, '/api/workspaces');
  const profiles = await json(page, '/api/agents');
  await attach(page, 'Desktop');
  await page.getByRole('button', { name: 'Use automatic placement', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  await expect(sheet).toBeVisible();
  await expect(
    sheet.getByRole('button', { name: 'Hire and create workspace', exact: true })
  ).toBeEnabled({ timeout: 30_000 });
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Desktop');
  await expect(sheet.getByLabel(/Also watch/)).toHaveCount(0);
  await expect(sheet).toContainText('Desktop Manager');
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
  await page.screenshot({ path: `${evidence}/suggested-review.png`, fullPage: true });
  await sheet
    .getByRole('button', { name: 'Hire and create workspace', exact: true })
    .scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${evidence}/suggested-confirmation.png`, fullPage: true });
  const buildID = await page.evaluate(
    () => (window as any).sessionManager.workspaceBuild.session.id
  );
  await sheet.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(sheet).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => Boolean((window as any).PersonalAssistantPanel?.open));
  await page.evaluate(() => (window as any).PersonalAssistantPanel.open());
  await page.getByRole('button', { name: 'Return to workspace draft', exact: true }).click();
  await expect(sheet).toBeVisible();
  expect(await page.evaluate(() => (window as any).sessionManager.workspaceBuild.session.id)).toBe(
    buildID
  );
  await sheet.getByRole('button', { name: 'Cancel draft', exact: true }).click();
  await expect(sheet).toBeHidden();
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
  await page.screenshot({ path: `${evidence}/cancel.png`, fullPage: true });
});

test('review then one map click creates only the linked workspace and manager; preview alone is inert', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const source = join(sandbox, 'Downloads');
  // The demo ages files to minute precision; two can still be inside the real
  // settling window near a minute boundary. Make this golden count explicit.
  const settled = new Date(Date.now() - 60_000);
  for (const name of readdirSync(source)) utimesSync(join(source, name), settled, settled);
  const bytes = Object.fromEntries(
    readdirSync(source).map(name => [name, readFileSync(join(source, name)).toString('base64')])
  );
  const before = await json(page, '/api/workspaces');
  const profiles = await json(page, '/api/agents');
  const inference: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/(turns|ask)$/.test(new URL(request.url()).pathname))
      inference.push(request.url());
  });
  await attach(page, 'Downloads', true);
  await page.getByRole('button', { name: 'Review setup', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  await expect(sheet).toBeVisible();
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(page.locator('[data-ws-map-placement-preview]')).toHaveCount(0);
  await expect(sheet.getByRole('region', { name: 'Before you confirm' })).toContainText(
    'Downloads'
  );
  await expect(
    sheet.getByRole('button', { name: 'Hire and create workspace', exact: true })
  ).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).click();
  await expect(sheet).toHaveClass(/assisted-placement-host--map/, { timeout: 30_000 });
  await expect(sheet).toBeHidden();
  await expect(page.locator('#addFolderModal')).toBeHidden();
  await expect(page.locator('.modal-backdrop')).toHaveCount(0);
  await expect(sheet.getByLabel('Workspace name')).toHaveCount(0);
  await expect(sheet.getByRole('region', { name: 'Before you confirm' })).toHaveCount(0);
  const controls = page.locator('[data-ws-map-placement-controls]');
  await expect(controls).toContainText('Click open ground or press Enter to hire');
  const canvas = page.locator('[data-ws-map-viewport]').filter({ visible: true }).first();
  await canvas.focus();
  await canvas.press('ArrowRight');
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(source, 'Filed'))).toBe(false);
  await page.screenshot({ path: `${evidence}/map-ready-to-create.png`, fullPage: true });
  const bounds = await canvas.boundingBox();
  await canvas.click({ position: { x: bounds!.width * 0.25, y: bounds!.height * 0.65 } });
  const candidate = await page.evaluate(() => ({
    ...(window as any).sessionManager.workspaceBuild.placement.candidate
  }));
  await expect(sheet.getByRole('heading', { name: 'Manager hired' })).toBeVisible({
    timeout: 60_000
  });
  const workspaces = (await json(page, '/api/workspaces')).folders;
  expect(workspaces.length).toBe(before.folders.length + 1);
  const created = workspaces.find((workspace: any) => workspace.name === 'Downloads');
  expect(created.parent_id || '').toBe('');
  expect(created.agents).toEqual(['Downloads Manager']);
  expect(created.open_task_count).toBe(0);
  await expect(sheet).toContainText('Filing was not installed. No scan was run.');
  expect(created.shape).toBe('anchored');
  expect(created.directory_references).toHaveLength(1);
  expect(created.directory_references[0].path).toBe(source);
  const stored = JSON.parse(readFileSync(join(sandbox, 'Ori Workspaces', created.folder_slug, 'workspace.json'), 'utf8'));
  expect(stored.mcp_bindings).toEqual([expect.objectContaining({
    alias: 'anchor-folder', explicit_access: true, enabled: false
  })]);
  expect(stored.tasks || []).toEqual([]);
  const layout = await json(page, '/api/workspace-map/layout');
  expect(layout.layout.positions[created.id]).toMatchObject(candidate);
  expect(existsSync(join(source, 'Filed'))).toBe(false);
  for (const [name, content] of Object.entries(bytes))
    expect(readFileSync(join(source, name)).toString('base64')).toBe(content);
  expect(inference).toEqual([]);
  await expect(sheet).toContainText('requested position is saved');
  await page.screenshot({ path: `${evidence}/map-result.png`, fullPage: true });
});

test('editable slots stage a new agent, assign a saved agent and replace the folder without a model', async ({
  page
}) => {
  const editingEvidence = `${evidence}/editing`;
  mkdirSync(editingEvidence, { recursive: true });
  const inference: string[] = [];
  const edits: string[] = [];
  page.on('request', request => {
    if (/\/(turns|ask)(?:\?|$)/.test(request.url())) inference.push(request.url());
    if (request.method() !== 'GET' && /\/(draft|folder|manager-confirm)$/.test(request.url()))
      edits.push(request.url());
  });
  const folder = join(sandbox, 'placement-replacement');
  mkdirSync(folder, { mode: 0o750 });
  const incompatible = join(sandbox, 'placement-code-project');
  mkdirSync(incompatible, { mode: 0o750 });
  writeFileSync(join(incompatible, 'go.mod'), 'module example.com/synthetic\n', { mode: 0o600 });
  const file = join(folder, 'receipt.pdf');
  writeFileSync(file, 'synthetic receipt, unchanged', { mode: 0o600 });
  const old = new Date(Date.now() - 3_600_000);
  utimesSync(file, old, old);
  const before = await json(page, '/api/workspaces');
  const profiles = await json(page, '/api/agents');
  const saved = await json(page, `/api/agents/${savedAgent}/detail`);
  await attach(page, 'Desktop');
  await page.getByRole('button', { name: 'Use automatic placement', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Choose agent', exact: true }).click();
  const roster = page.locator('#workspaceRoleRoster');
  await roster.getByRole('button', { name: 'Clear Manager', exact: true }).click();
  await roster
    .getByRole('button', { name: 'Create an agent for Manager', exact: true })
    .click();
  const form = page.locator('#addAgentModal');
  await expect(form).toBeVisible();
  await form.locator('[data-agent-create-field=name]').fill('Staged Manager');
  await form.getByRole('button', { name: 'Add to team', exact: true }).click();
  await expect(form).toBeHidden();
  await page.getByRole('button', { name: 'Return to workspace review', exact: true }).click();
  await expect(sheet).toContainText('Staged Manager');
  expect(await json(page, '/api/agents')).toEqual(profiles);
  await page.screenshot({ path: `${editingEvidence}/staged-agent.png`, fullPage: true });
  await sheet.getByRole('button', { name: 'Browse setup cards', exact: true }).click();
  const savedCard = sheet
    .getByRole('list', { name: 'Available setup cards' })
    .getByRole('button', { name: new RegExp(`^${savedAgent} `) });
  await expect(savedCard).toBeEnabled();
  const staleKey = await savedCard.getAttribute('data-placement-card');
  // Both ends must be visible before pointer-down; scrolling between down and
  // move cancels Chromium's native drag rather than exercising a drop.
  await savedCard.evaluate(element => element.scrollIntoView({ block: 'center' }));
  await savedCard.dragTo(sheet.getByRole('region', { name: 'Manager role', exact: true }));
  await expect(sheet.getByRole('region', { name: 'Manager role', exact: true })).toContainText(
    `${savedAgent} · saved agent`
  );
  await expect(
    sheet.getByRole('button', { name: 'Hire and create workspace', exact: true })
  ).toBeEnabled({ timeout: 30_000 });
  for (const payload of [staleKey, `{"agent":"${savedAgent}","path":"/arbitrary"}`]) {
    const beforeEdits = edits.length;
    const data = await page.evaluateHandle(value => {
      const data = new DataTransfer();
      data.setData('application/x-ori-placement-card', value!);
      return data;
    }, payload);
    await sheet
      .getByRole('region', { name: 'Manager role', exact: true })
      .dispatchEvent('drop', { dataTransfer: data });
    await expect(sheet.getByRole('status')).toContainText('Use a current setup card');
    expect(edits.length).toBe(beforeEdits);
  }
  // The ordinary no-drag role controls reach the same canonical assignment.
  await sheet.getByRole('button', { name: 'Choose agent', exact: true }).click();
  await roster.getByRole('button', { name: 'Clear Manager', exact: true }).click();
  await roster
    .getByRole('button', { name: 'Use an agent you have for Manager', exact: true })
    .click();
  await page
    .getByRole('button', { name: `Assign ${savedAgent} to Manager`, exact: true })
    .click();
  await page.getByRole('button', { name: 'Return to workspace review', exact: true }).click();
  await expect(sheet).toContainText(`${savedAgent} · saved agent`);
  await sheet.getByLabel('Workspace name').fill('Filing desk');
  await sheet.getByLabel('Goal', { exact: true }).fill('음악 — retain this exact goal.');
  await sheet.getByLabel('Goal', { exact: true }).press('Tab');
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).click();
  await expect(page.locator('[data-ws-map-placement-preview]')).toBeVisible();
  await expect(page.locator('.ws-map-placement-preview-name')).toHaveText('Draft · Filing desk');
  await expect(sheet).toBeHidden();
  await page.locator('[data-ws-map-placement-back]').click();
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Filing desk');
  await expect(sheet.getByLabel('Goal', { exact: true })).toHaveValue(
    '음악 — retain this exact goal.'
  );
  await sheet.getByRole('button', { name: 'Use automatic placement', exact: true }).click();
  await expect(page.locator('[data-ws-map-placement-preview]')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Choose folder', exact: true }).click();
  const chooser = page.locator('#workspaceBuildPane');
  await chooser.getByLabel('or paste a folder path', { exact: true }).fill(folder);
  await chooser.getByRole('button', { name: 'Use this path', exact: true }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(folder);
  await sheet.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await chooser.getByLabel('or paste a folder path', { exact: true }).fill(incompatible);
  await chooser.getByRole('button', { name: 'Use this path', exact: true }).click();
  await expect(sheet.getByRole('status')).toContainText('different kind of project');
  // Refusal returns the retained canonical draft. Reopen and cancel the in-app
  // chooser separately; this is not a native dialog observation.
  await sheet.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await chooser.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sheet.getByRole('region', { name: 'Anchored folder', exact: true })).toContainText(
    folder
  );
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Filing desk');
  await sheet.getByRole('status').scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${editingEvidence}/refused-folder.png`, fullPage: true });
  const cards = sheet.getByRole('list', { name: 'Available setup cards' });
  const desktop = cards.getByRole('button', { name: /^Desktop / });
  await expect(desktop).toBeEnabled();
  await desktop.evaluate(element =>
    element.scrollIntoView({ block: 'center', behavior: 'instant' })
  );
  // Start the native drag inside Desktop before moving across adjacent cards.
  // dragTo scrolls the destination after mouse-down, which can start the drag
  // on the replacement card instead even though Desktop received pointer-down.
  const source = (await desktop.boundingBox())!;
  const slot = sheet.getByRole('region', { name: 'Anchored folder', exact: true });
  const x = source.x + source.width / 2,
    y = source.y + source.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 10, y, { steps: 3 });
  await slot.hover();
  await page.mouse.up();
  await expect(sheet.getByRole('region', { name: 'Anchored folder', exact: true })).toContainText(
    join(sandbox, 'Desktop')
  );
  await cards.getByRole('button', { name: /^placement-replacement / }).click();
  await expect(
    sheet.getByRole('button', { name: 'Use selected folder', exact: true })
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('region', { name: 'Anchored folder', exact: true })).toContainText(
    folder
  );
  await sheet.getByRole('button', { name: 'Hide setup cards', exact: true }).click();
  await expect(sheet.getByLabel(/Also watch/)).toHaveCount(0);
  const confirm = sheet.getByRole('button', { name: 'Hire and create workspace', exact: true });
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  await expect(sheet).toContainText('No Filing access, scan, monitoring or Filed/');
  await expect(sheet.getByRole('region', { name: 'Before you confirm' })).toContainText(
    '음악 — retain this exact goal.'
  );
  await confirm.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${editingEvidence}/edited-confirmation.png`, fullPage: true });
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(folder, 'Filed'))).toBe(false);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
  await confirm.click();
  await expect(sheet.getByRole('heading', { name: 'Manager hired' })).toBeVisible({
    timeout: 60_000
  });
  const workspaces = (await json(page, '/api/workspaces')).folders;
  const created = workspaces.find((workspace: any) => workspace.name === 'Filing desk');
  expect(workspaces.length).toBe(before.folders.length + 1);
  expect(created.agents).toEqual([savedAgent]);
  expect(created.directory_references.some((reference: any) => reference.path === folder)).toBe(
    true
  );
  expect(created.open_task_count).toBe(0);
  expect(existsSync(join(folder, 'Filed'))).toBe(false);
  const after = await json(page, `/api/agents/${savedAgent}/detail`);
  for (const field of ['model', 'temperature', 'system_prompt', 'allow_web_search', 'appearance'])
    expect(after[field]).toEqual(saved[field]);
  expect(readFileSync(file, 'utf8')).toBe('synthetic receipt, unchanged');
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
  const detail = JSON.parse(readFileSync(join(sandbox, 'Ori Workspaces', created.folder_slug, 'workspace.json'), 'utf8'));
  expect(detail.mission).toBe('음악 — retain this exact goal.');
  expect(inference).toEqual([]);
  // The roster's file-watched origin projection trails the real assignment.
  // Let that pre-existing result settle before the next cancellation snapshot;
  // retain every field in the subsequent no-mutation comparison.
  await expect
    .poll(
      async () => {
        const roster = await json(page, '/api/agents');
        return roster.agents
          .find((agent: any) => agent.name === savedAgent)
          ?.origin?.customised_in?.some((workspace: any) => workspace.id === created.id);
      },
      { timeout: 10_000 }
    )
    .toBe(true);
  await page.screenshot({ path: `${editingEvidence}/edited-result.png`, fullPage: true });
});

test('Escape from placement returns to review; cancellation creates no resources', async ({
  page
}) => {
  const before = await json(page, '/api/workspaces');
  const profiles = await json(page, '/api/agents');
  await attach(page, 'Desktop', true);
  await page.getByRole('button', { name: 'Review setup', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).click();
  await expect(page.locator('[data-ws-map-placement-preview]')).toBeVisible();
  await expect(sheet).toBeHidden();
  await page.locator('[data-ws-map-viewport]').filter({ visible: true }).first().press('Escape');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Cancel draft', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('#addFolderModal')).toBeHidden();
  await expect(page.locator('[data-ws-map-placement-preview]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).sessionManager.workspaceBuild)).toBeNull();
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
});

test('two tabs preserve current consent; explicit reload, Back and map view changes retain the same draft without creating', async ({
  page,
  context
}) => {
  const recoveryEvidence = `${evidence}/recovery`;
  mkdirSync(recoveryEvidence, { recursive: true });
  const before = await json(page, '/api/workspaces');
  const profiles = await json(page, '/api/agents');
  await attach(page, 'Desktop');
  await page.getByRole('button', { name: 'Use automatic placement', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  const confirm = sheet.getByRole('button', { name: 'Hire and create workspace', exact: true });
  await expect(confirm).toBeEnabled({ timeout: 30_000 });
  const id = await page.evaluate(() => (window as any).sessionManager.workspaceBuild.session.id);
  const conversation = await page.evaluate(
    () =>
      (window as any).sessionManager.workspaceBuild.session.placement_source.target.conversation_id
  );
  const other = await context.newPage();
  other.setDefaultTimeout(15_000);
  await installLocalCdn(other);
  try {
    await other.goto('/');
    await other.waitForFunction(() => Boolean((window as any).PersonalAssistantPanel?.open));
    await other.locator('#personalAssistantLauncher').click();
    await other.locator('#personalAssistantConversationMenu').click();
    await other.locator('#personalAssistantConversationContinue').click();
    await other.locator(`[data-conversation-id="${conversation}"]`).click();
    await other.getByRole('button', { name: 'Return to workspace draft', exact: true }).click();
    const newer = other.locator('#assistedWorkspacePlacementPanel');
    await expect(
      newer.getByRole('button', { name: 'Hire and create workspace', exact: true })
    ).toBeEnabled({ timeout: 30_000 });
    await newer.getByLabel('Workspace name').fill('Saved in another tab');
    await newer.getByLabel('Goal', { exact: true }).fill('Keep the current goal.');
    await newer.getByLabel('Goal', { exact: true }).press('Tab');
    await expect(
      newer.getByRole('button', { name: 'Hire and create workspace', exact: true })
    ).toBeEnabled({ timeout: 30_000 });
    await sheet.getByLabel('Workspace name').fill('Local unsaved name');
    await sheet.getByLabel('Workspace name').press('Tab');
    await expect(sheet.getByRole('status')).toContainText('changed in another tab');
    await expect(confirm).toBeDisabled();
    await expect(sheet.getByLabel('Workspace name')).toHaveValue('Local unsaved name');
    const stored = await json(page, `/api/workspaces/build-sessions/${id}`);
    expect(stored.session.draft.name).toBe('Saved in another tab');
    await sheet.getByRole('status').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${recoveryEvidence}/other-tab-conflict.png`, fullPage: true });
    await sheet
      .getByRole('button', { name: 'Discard local edits & load saved draft', exact: true })
      .click();
    await expect(sheet.getByLabel('Workspace name')).toHaveValue('Saved in another tab');
    await expect(sheet.getByLabel('Goal', { exact: true })).toHaveValue('Keep the current goal.');
    await expect(sheet.getByLabel(/Also watch/)).toHaveCount(0);
    // A concurrent edit can invalidate a review in flight. Refresh explicitly
    // rather than treating the loaded team as authority to create.
    const refresh = sheet.getByRole('button', { name: 'Refresh permission review' });
    if (await refresh.isVisible()) await refresh.click();
    await expect(confirm).toBeEnabled({ timeout: 30_000 });
  } finally {
    await other.close();
  }
  await sheet.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(sheet).toBeHidden();
  const resume = page.getByRole('button', { name: 'Return to workspace draft', exact: true });
  await expect(resume).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Saved in another tab');
  expect(await page.evaluate(() => (window as any).sessionManager.workspaceBuild.session.id)).toBe(
    id
  );
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).click();
  await expect(page.locator('[data-ws-map-placement-preview]')).toBeVisible();
  const canvas = page.locator('[data-ws-map-viewport]').filter({ visible: true }).first();
  await canvas.focus();
  await canvas.press('ArrowRight');
  const candidate = await page.evaluate(
    () => (window as any).sessionManager.workspaceBuild.placement.candidate
  );
  // Keyboard Back preserves this preview without mouse travel choosing a
  // different hover position on the way to the toolbar.
  await page.locator('[data-ws-map-placement-back]').focus();
  await page.keyboard.press('Enter');
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Saved in another tab');
  await expect(sheet.getByLabel(/Also watch/)).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-ws-map-placement-preview]')).toBeVisible();
  expect(
    await page.evaluate(() => (window as any).sessionManager.workspaceBuild.placement.candidate)
  ).toEqual(candidate);
  await goToFiles(page);
  await expect(page.locator('#addFolderModal')).toBeVisible();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Workspace name')).toHaveValue('Saved in another tab');
  await expect(sheet.getByLabel(/Also watch/)).toHaveCount(0);
  await sheet.getByRole('region', { name: 'Before you confirm' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${recoveryEvidence}/map-hidden-review.png`, fullPage: true });
  await sheet.getByRole('button', { name: 'Cancel draft', exact: true }).click();
  await expect(sheet).toBeHidden();
  expect((await json(page, '/api/workspaces')).folders).toEqual(before.folders);
  expect(await json(page, '/api/agents')).toEqual(profiles);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
});

test('a lost real confirmation retains the reviewed map position without replay', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const recoveryEvidence = `${evidence}/recovery`;
  mkdirSync(recoveryEvidence, { recursive: true });
  const before = await json(page, '/api/workspaces');
  let confirmations = 0;
  let positionWrites = 0;
  const inference: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && /\/(turns|ask)$/.test(new URL(request.url()).pathname))
      inference.push(request.url());
  });
  await page.route(/\/api\/workspaces\/build-sessions\/[^/]+\/manager-confirm$/, async route => {
    confirmations++;
    const real = await route.fetch();
    expect(real.ok()).toBeTruthy();
    // Effects and receipt are real; only delivery of this reply is lost.
    await route.abort('failed');
  });
  await page.route('**/api/workspace-map/layout', async route => {
    const request = route.request();
    if (
      request.method() === 'PATCH' &&
      request.postDataJSON()?.operations?.some((op: any) => op.op === 'set_positions')
    ) {
      positionWrites++;
    }
    await route.continue();
  });
  await attach(page, 'Desktop', true);
  await page.getByRole('button', { name: 'Review setup', exact: true }).click();
  const sheet = page.locator('#assistedWorkspacePlacementPanel');
  await sheet.getByRole('button', { name: 'Place & create on map', exact: true }).click();
  await expect(page.locator('[data-ws-map-placement-preview]')).toBeVisible();
  const canvas = page.locator('[data-ws-map-viewport]').filter({ visible: true }).first();
  await canvas.focus();
  await canvas.press('ArrowRight');
  const bounds = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: bounds.width * 0.75, y: bounds.height * 0.65 } });
  const candidate = await page.evaluate(
    () => (window as any).sessionManager.workspaceBuild.placement.candidate
  );
  await expect(sheet.getByRole('heading', { name: 'Manager hired' })).toBeVisible({
    timeout: 30_000
  });
  await expect(sheet).toContainText('Assigned: Desktop Manager');
  await expect(sheet).toContainText('No scan was run');
  expect(confirmations).toBe(1);
  expect(positionWrites).toBe(0);
  const folders = (await json(page, '/api/workspaces')).folders;
  const created = folders.find((workspace: any) => workspace.name === 'Desktop');
  expect(folders.length).toBe(before.folders.length + 1);
  expect(created.agents).toEqual(['Desktop Manager']);
  expect(created.open_task_count).toBe(0);
  await expect(sheet.getByRole('button', { name: 'Retry position only' })).toHaveCount(0);
  const layout = await json(page, '/api/workspace-map/layout');
  expect(layout.layout.positions[created.id]).toMatchObject(candidate);
  expect(confirmations).toBe(1);
  await page.screenshot({ path: `${recoveryEvidence}/position-recovered.png`, fullPage: true });
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toBeHidden();
  const headline = page.locator('#personalAssistantFolderOfferHeadline');
  await expect(headline).toHaveText('✓ Desktop is ready');
  await expect(page.locator('#personalAssistantActiveFolder')).toBeHidden();
  await expect(
    page.getByRole('button', { name: 'Return to workspace draft', exact: true })
  ).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open workspace', exact: true })).toBeFocused();
  await page.reload();
  await page.waitForFunction(() => Boolean((window as any).PersonalAssistantPanel?.open));
  await page.evaluate(() => (window as any).PersonalAssistantPanel.open());
  await expect(headline).toHaveText('✓ Desktop is ready');
  await expect(page.locator('#personalAssistantActiveFolder')).toBeHidden();
  await expect(page.locator('#personalAssistantFolderOptionalTask')).toBeHidden();
  expect(confirmations).toBe(1);
  expect(positionWrites).toBe(0);
  const persisted = await json(page, '/api/workspace-map/layout');
  expect(persisted.layout.positions[created.id]).toEqual(candidate);
  expect(inference).toEqual([]);
  await page.screenshot({
    path: `${recoveryEvidence}/source-completed-history.png`,
    fullPage: true
  });
  const filingWrites: string[] = [];
  page.on('request', request => {
    if (
      request.method() !== 'GET' &&
      new URL(request.url()).pathname.startsWith(`/api/workspaces/${created.id}/file-janitor`)
    )
      filingWrites.push(request.url());
  });
  await expect(page.getByRole('link', { name: 'Open Filing', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Open workspace', exact: true }).click();
  await expect(page).toHaveURL(/\/workspaces\/desktop/);
  expect(existsSync(join(sandbox, 'Desktop', 'Filed'))).toBe(false);
  expect(confirmations).toBe(1);
  expect(positionWrites).toBe(0);
  expect(inference).toEqual([]);
  expect(filingWrites).toEqual([]);
  await page.screenshot({
    path: `${recoveryEvidence}/linked-workspace.png`,
    fullPage: true
  });
});
