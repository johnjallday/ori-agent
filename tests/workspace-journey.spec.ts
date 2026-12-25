import { expect, test, type Page, type APIRequestContext } from '@playwright/test';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { listWorkspaces } from './helpers/operate-ori';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';

const mobile = process.env.ORI_JOURNEY_MOBILE === '1';
const evidence = join(
  'tasks',
  'evidence-workspace-creation-journey',
  mobile ? 'mobile' : 'desktop'
);
if (mobile)
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    colorScheme: 'dark'
  });
const sandbox = process.env.ORI_JOURNEY_DEMO;
test.skip(!sandbox, 'Requires an isolated split-profile wt demo');
test.describe.configure({ mode: 'serial' });

async function prepare(page: Page, request: APIRequestContext) {
  const root = await realpath(sandbox!);
  expect(root).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(root, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  expect(
    (await (await request.get('/api/settings/workspace-root')).json()).default_workspace_root
  ).toBe(join(root, 'home', 'Ori Workspaces'));
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  if (mobile) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  }
  await request.post('/api/onboarding/skip');
  await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } });
  return join(root, 'home');
}

async function model(request: APIRequestContext, codexModel?: string) {
  const set = await request.post('/api/settings/system-model', {
    data: codexModel
      ? { provider: 'codex', model: codexModel }
      : { provider: 'claude', model: 'claude-sonnet-5-5' }
  });
  expect(set.ok()).toBeTruthy();
}

async function linked(page: Page, home: string, name: string) {
  const path = join(home, name);
  await mkdir(path, { recursive: true });
  await page.goto('/?view=map');
  await page.getByRole('button', { name: 'New Workspace', exact: true }).press('Enter');
  const form = page.locator('#nameWorkspaceModal');
  await form.locator('#newWorkspaceName').fill(name);
  await form.getByLabel('Goal').fill('Organize my references');
  await form.locator('summary').press('Enter');
  await form.getByRole('button', { name: 'Link a folder' }).click();
  const input = form.getByLabel('or paste a folder path');
  await expect(input).toBeEditable();
  await input.fill(path);
  return form;
}

test('a solo note survives a later hire, a lost reply and declining exploration', async ({
  page,
  request
}) => {
  const home = await prepare(page, request);
  const before = await listWorkspaces(request);
  const writes: string[] = [];
  page.on('request', r => {
    if (
      r.method() === 'POST' &&
      /\/welcome\/manager|\/look\b|\/create-operations\/.*\/confirm/.test(r.url())
    )
      writes.push(r.url());
  });
  const form = await linked(page, home, 'Field notes');
  await form.getByRole('button', { name: 'Create solo' }).press('Enter');
  await expect(page).toHaveURL(/\/field-notes$/);
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const base = `/api/workspaces/${id}`;
  await page.getByText('Write a checklist', { exact: true }).press('Enter');
  const manual = page.locator('.journey-sheet');
  await manual.getByLabel('Ticket 1').fill('Catalogue field notes');
  await manual.getByText('Add item').click();
  await manual.getByLabel('Ticket 2').fill('Compare observations');
  await expect(manual.getByText('Create 2 tickets')).toBeEnabled();
  await manual.screenshot({ path: join(evidence, '35-manual.png') });
  await manual.getByText('Maybe later').click();
  await page.locator('[data-welcome-note]').press('Enter');
  const editor = page.locator('#noteEditorModal');
  await editor.locator('#noteNameInput').fill('Keep me');
  await editor.locator('#notePreviewContent').click();
  await editor.locator('.note-live-line-input').fill('The lake in winter');
  const note = async () => {
    const notes = (await (await request.get(base + '/notes')).json()).notes;
    const saved = notes.find((n: { name: string }) => n.name === 'Keep me');
    return saved && (await (await request.get('/api/notes/' + saved.id)).json()).content;
  };
  await expect.poll(note).toBe('The lake in winter');
  await model(request);
  await page.reload();
  const welcome = page.locator('.journey-welcome');
  await expect(welcome).toBeVisible();
  await page.screenshot({ path: join(evidence, '10-solo.png') });
  await welcome.getByText('Meet a manager').click();
  const sheet = page.locator('.journey-sheet');
  await expect(sheet.locator('input')).toHaveValue('Robin');
  await sheet.screenshot({ path: join(evidence, '11-hire-later.png') });
  await page.route('**/welcome/manager', async route => {
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await sheet.getByRole('button', { name: 'Hire manager' }).click();
  await expect(welcome).toContainText('Robin');
  await expect(welcome).toContainText('model provider');
  await welcome.getByText('Allow first look').scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(evidence, '12-first-look.png') });
  await welcome.getByText('Not now').click();
  await expect(welcome.getByText('Allow first look')).toBeHidden();
  await page.reload();
  await expect(page.locator('body')).toHaveAttribute('data-workspace-id', id!);
  expect(await note()).toBe('The lake in winter');
  expect((await (await request.get(base + '/tickets')).json()).tickets || []).toEqual([]);
  const linkedDirs = (await (await request.get(base + '/directories')).json()).directories;
  expect(linkedDirs).toContainEqual(
    expect.objectContaining({ path: join(home, 'Field notes'), access: 'read' })
  );
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
  expect(writes).toHaveLength(2);
});

test('review Back and retry a failed linked hire without repeating creation', async ({
  page,
  request
}) => {
  const home = await prepare(page, request);
  await model(request);
  const before = await listWorkspaces(request);
  await page.setViewportSize({ width: 390, height: 844 });
  const form = await linked(page, home, 'Notebook');
  const meet = form.getByText('Meet a manager');
  await meet.click();
  const sheet = page.locator('.journey-sheet');
  await sheet.locator('input').fill('Clover');
  await sheet.getByLabel('Appearance').selectOption('');
  await sheet.getByText('Back').press('Enter');
  await expect(form.getByLabel('Goal')).toHaveValue('Organize my references');
  await expect(form.getByText('Link read-only · Notebook')).toBeVisible();
  expect(await listWorkspaces(request)).toHaveLength(before.length);
  await meet.click();
  await expect(sheet.locator('input')).toHaveValue('Clover');
  await expect(sheet.getByLabel('Appearance')).toHaveValue('');
  await sheet.screenshot({ path: join(evidence, '13-linked-hire.png') });
  await page.route(
    '**/welcome/manager',
    route => route.fulfill({ status: 409, json: { error: 'Choice changed' } }),
    { times: 1 }
  );
  await sheet.getByText('Create & hire').click();
  await expect(form.locator('[data-create-status]')).toContainText(
    'Workspace created. Choice changed'
  );
  await form.screenshot({ path: join(evidence, '14-retry.png') });
  await form.getByText('Retry hire').click();
  await expect(sheet.getByLabel('Appearance')).toHaveValue('');
  await sheet.getByText('Hire manager').click();
  await expect(page).toHaveURL(/\/notebook$/);
  await expect(page.locator('.journey-welcome')).toContainText('Clover');
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
});

test('Album Release: verified map arrival, pause, retry just the layout and reach the studio', async ({
  page,
  request
}) => {
  await prepare(page, request);
  await model(request);
  await freshGuidedHQ(request);
  const before = await listWorkspaces(request);
  await page.goto('/?view=map');
  await expect(page.locator('.ws-map-tile.is-hq')).toBeVisible();
  await page.getByRole('button', { name: 'Add workspace', exact: true }).click();
  const form = page.locator('#nameWorkspaceModal');
  await form.locator('#newWorkspaceName').fill('Album Release');
  await form.getByLabel('Goal').fill('Release my debut album in June');
  await form.screenshot({ path: join(evidence, '20-album.png') });
  await form.getByText('Meet a manager').click();
  const sheet = page.locator('.journey-sheet');
  await expect(sheet.locator('input')).toHaveValue('Milo');
  await sheet.screenshot({ path: join(evidence, '21-milo.png') });
  let layout = 0,
    hires = 0,
    creates = 0;
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    if (r.url().endsWith('/welcome/manager')) hires++;
    if (r.url().endsWith('/confirm')) creates++;
  });
  await page.route('**/api/workspace-map/layout', async route => {
    if (route.request().method() === 'PATCH' && ++layout === 1) {
      expect((await route.fetch()).ok()).toBeTruthy();
      return route.abort();
    }
    await route.continue();
  });
  await sheet.getByText('Create & hire').press('Enter');
  if (!mobile) {
    await sheet.getByText('Retry layout').click();
    const motion = page.locator('[data-creation-map-status]');
    await expect(motion).toContainText('Building Album Release');
    await motion.getByText('Pause').press('Enter');
    await page.screenshot({ path: join(evidence, '22-building.png') });
    await motion.getByText('Resume').press('Enter');
    await expect(motion).toContainText('Milo is on the way');
    await expect(page.locator('.everyday-walker')).toBeVisible();
    await page.screenshot({ path: join(evidence, '23-walk.png') });
  }
  await expect(page).toHaveURL(/\/album-release$/);
  await expect(page.locator('.journey-studio')).toContainText('Milo');
  await page.locator('.journey-studio').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(evidence, '24-studio.png') });
  expect({ layout, hires, creates }).toEqual({ layout: mobile ? 0 : 1, hires: 1, creates: 1 });
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const base = `/api/workspaces/${id}`;
  const tickets = async () => (await (await request.get(base + '/tickets')).json()).tickets || [];
  const welcome = page.locator('.journey-studio');
  // The real preview resolves Milo's workspace model. Script only generation
  // so retries, edits and assignment assertions never depend on paid inference.
  const turns: string[] = [];
  const items = [
    { title: 'Review the finished mixes' },
    { title: 'Check the cover artwork' },
    { title: 'Pitch independent radio stations', specialist: 'promotion' },
    { title: 'Choose a release date and distribution channels' }
  ];
  await page.route('**/welcome/plan', async route => {
    const body = route.request().postDataJSON();
    if (body.action === 'preview') return route.continue();
    expect(body.review).toBeTruthy();
    turns.push(body.action);
    if (turns.length === 1)
      return route.fulfill({ status: 503, json: { error: 'No usable reply' } });
    if (body.action === 'draft') {
      if (body.feedback) {
        expect(body.draft).toContain('Review the finished mixes');
        expect(body.feedback).toBe('Check credits too');
        return route.fulfill({
          json: {
            items: items.map((item, i) =>
              i === 1 ? { title: 'Review credits and artwork' } : item
            )
          }
        });
      }
      return route.fulfill({ json: { items } });
    }
    if (!body.answers.length)
      return route.fulfill({
        json: {
          question: 'Where are you with recording?',
          options: ['Still writing', 'Finished mixing']
        }
      });
    expect(body.answers[0].answer).toBe('Finished mixing');
    if (body.answers.length === 1)
      return route.fulfill({
        json: {
          question: 'How do you want people to discover the finished record?',
          options: ['Radio', 'Live shows']
        }
      });
    expect(body.answers[1].answer).toBe('Independent radio stations');
    return route.fulfill({ json: { items } });
  });
  const plan = welcome.getByText('Plan with Milo', { exact: true });
  await plan.click();
  await expect(sheet).toContainText('Anthropic');
  await sheet.screenshot({ path: join(evidence, '36-consent.png') });
  expect(turns).toEqual([]);
  await sheet.getByText('Draft a plan now').click();
  await expect(sheet.getByRole('alert')).toContainText('No usable reply');
  await sheet.getByText('Draft a plan now').click();
  await expect(sheet.getByLabel('Ticket 1')).toHaveValue(items[0].title);
  await sheet.getByText('Maybe later').click();
  expect(await tickets()).toHaveLength(0);
  await plan.click();
  await sheet.getByText('Start interview').press('Enter');
  await sheet.getByText('Finished mixing').click();
  await sheet.screenshot({ path: join(evidence, '37-interview.png') });
  await sheet.getByLabel('Your answer').press('Enter');
  await expect(sheet).toContainText('finished record');
  await sheet.getByLabel('Your answer').fill('Independent radio stations');
  await sheet.screenshot({ path: join(evidence, '38-follow-up.png') });
  await sheet.getByText('Continue').click();
  await sheet.getByText('Refine with Milo').click();
  await sheet.getByLabel('What should change?').fill('Check credits too');
  await sheet.getByLabel('What should change?').press('Enter');
  await expect(sheet.getByLabel('Ticket 2')).toHaveValue('Review credits and artwork');
  expect(turns).toEqual(['draft', 'draft', 'interview', 'interview', 'interview', 'draft']);
  expect(await tickets()).toHaveLength(0);
  await sheet.getByLabel('Ticket 1').fill('Approve the final masters');
  await sheet.getByLabel('Include item 2').uncheck();
  expect(
    await sheet
      .locator('.journey-item textarea')
      .evaluateAll(fields => fields.every(field => field.scrollHeight <= field.clientHeight + 1))
  ).toBe(true);
  await sheet.screenshot({ path: join(evidence, '25-selection.png') });
  let attempts = 0;
  await page.route('**/api/workspaces/*/welcome/tickets', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts++;
    if (attempts === 1) {
      expect((await route.fetch()).status()).toBe(201);
      return route.abort();
    }
    if (attempts === 2) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
    await route.continue();
  });
  await sheet.getByText('Create 3 tickets').dblclick();
  await expect(sheet).toContainText('2 of 3 confirmed');
  await sheet.screenshot({ path: join(evidence, '26-partial.png') });
  await sheet.getByText('Retry tickets').click();
  await expect(welcome.getByText('Meet June')).toBeVisible();
  expect(attempts).toBe(4);
  const titles = (await tickets()).map((t: { title: string }) => t.title).sort();
  expect(titles).toEqual([
    'Approve the final masters',
    'Choose a release date and distribution channels',
    'Pitch independent radio stations'
  ]);
  await welcome.getByText('Meet June').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: join(evidence, '27-june.png') });
  await welcome.getByText('Not now').click();
  await page.reload();
  await expect(welcome.getByText('Meet June')).toHaveCount(0);
  await welcome.getByText('Invite a specialist').click();
  await expect(sheet.locator('input')).toHaveValue('June');
  await sheet.screenshot({ path: join(evidence, '28-assign.png') });
  let invites = 0;
  await page.route('**/welcome/specialist', async route => {
    invites++;
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await sheet.getByText('Hire & assign').click();
  await expect(sheet).toBeHidden();
  await page.reload();
  const workspace = await (await request.get(base)).json();
  expect(workspace.agent_instances.map((a: { name: string }) => a.name).sort()).toEqual([
    'June',
    'Milo'
  ]);
  expect(workspace.entry_agent_name).toBe('Milo');
  expect(invites).toBe(1);
  const saved = await tickets();
  expect(saved).toHaveLength(3);
  for (const t of saved) {
    expect(t.state).toBe('ready');
    expect(t.awaiting_execution_intent).toBe(true);
    expect(t.schedule_enabled).not.toBe(true);
    expect(t.assignee || '').toBe(t.title.includes('radio') ? 'June' : '');
  }
  await page.locator('[data-cmd-view-mode="tickets"]').click();
  await expect(page.getByText('Approve the final masters', { exact: true }).first()).toBeVisible();
  await page.screenshot({ path: join(evidence, '29-tickets.png') });
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
});

// Three opt-in turns in a disposable demo. Use Claude by default, or name
// the signed-in CLI model explicitly to exercise Codex review and delivery.
const codexModel = process.env.ORI_JOURNEY_CODEX_MODEL;
if (process.env.ORI_JOURNEY_LIVE === '1' || codexModel) {
  test('live interview: a neighborhood seed swap, no ticket without confirmation', async ({
    page,
    request
  }) => {
    test.setTimeout(180_000);
    await prepare(page, request);
    await model(request, codexModel);
    const liveEvidence = codexModel ? join(evidence, 'codex') : evidence;
    await mkdir(liveEvidence, { recursive: true });
    const sends: boolean[] = [];
    page.on('request', r => {
      if (!r.url().endsWith('/welcome/plan')) return;
      const body = r.postDataJSON();
      if (body.action !== 'preview') sends.push(body.codex_cli === true);
    });
    await page.goto('/?view=map');
    await page.getByRole('button', { name: 'Add workspace', exact: true }).click();
    const form = page.locator('#nameWorkspaceModal');
    await form.locator('#newWorkspaceName').fill('Neighborhood seed swap');
    await form.getByLabel('Goal').fill('Run a free neighborhood seed exchange next March');
    await form.getByText('Meet a manager').click();
    const sheet = page.locator('.journey-sheet');
    await sheet.locator('input').fill('Mara');
    await sheet.getByText('Create & hire').click();
    await page.locator('[data-first-checklist]').click();
    if (codexModel) {
      await expect(sheet).toContainText(`Codex CLI (OpenAI) · ${codexModel}`);
      await expect(sheet).toContainText('Codex sign-in without tools');
      await expect(sheet).toContainText('limit generated tokens');
      await sheet.screenshot({ path: join(liveEvidence, '38-codex-review.png') });
    } else await expect(sheet).toContainText('Anthropic (api.anthropic.com)');
    expect(sends).toEqual([]);
    await sheet.getByText('Start interview').click();
    const answer = sheet.getByLabel('Your answer');
    await expect(answer).toBeEditable({ timeout: 50_000 });
    await sheet.screenshot({ path: join(liveEvidence, '39-live-question.png') });
    await answer.fill('The library is booked for 30 people. I have no budget and need volunteers.');
    await sheet.getByText('Continue').click();
    await expect(answer).toHaveValue('', { timeout: 50_000 });
    await sheet.screenshot({ path: join(liveEvidence, '40-live-follow-up.png') });
    await answer.fill(
      'Recruit two helpers from the garden club and provide bilingual seed labels.'
    );
    await sheet.getByText('Draft a plan now').click();
    await expect(sheet.getByLabel('Ticket 1')).toBeEditable({ timeout: 50_000 });
    await sheet.screenshot({ path: join(liveEvidence, '41-live-draft.png') });
    expect(sends).toEqual(Array(3).fill(Boolean(codexModel)));
    const titles = await sheet
      .locator('.journey-item textarea')
      .evaluateAll(inputs => inputs.map(input => (input as HTMLTextAreaElement).value));
    expect(titles.join(' ')).toMatch(/bilingual|garden club|helper|volunteer/i);
    await sheet.getByText('Maybe later').click();
    const id = await page.locator('body').getAttribute('data-workspace-id');
    expect(
      (await (await request.get(`/api/workspaces/${id}/tickets`)).json()).tickets || []
    ).toHaveLength(0);
  });
}

test('a changed saved selection cannot create; re-review and skip the arrival', async ({
  page,
  request
}) => {
  await prepare(page, request);
  const before = await listWorkspaces(request);
  const options = '/api/workspace-team-options';
  const saved = async () =>
    (await (await request.get(options)).json()).saved.find(
      (a: { name: string }) => a.name === 'June'
    );
  const agent = await saved();
  expect(agent?.revision).toBeTruthy();
  await page.goto('/?view=map');
  await expect(page.locator('.ws-map-tile.is-hq')).toBeVisible();
  await page.getByRole('button', { name: 'Add workspace', exact: true }).click();
  const form = page.locator('#nameWorkspaceModal');
  await form.locator('#newWorkspaceName').fill('Shared references');
  const meet = form.getByText('Meet a manager');
  await meet.click();
  const sheet = page.locator('.journey-sheet');
  await expect(sheet.getByLabel('Team member')).toBeVisible();
  // A workspace-specific manager can't be borrowed from another workspace.
  await expect(sheet.locator('[data-source] option[value="Robin"]')).toHaveCount(0);
  await sheet.getByLabel('Team member').selectOption('June');
  await expect(sheet).toContainText('stay unchanged');
  await page.route('**' + options, route => route.fulfill({ json: { saved: [] } }), { times: 1 });
  await sheet.getByText('Create & assign').press('Enter');
  await expect(sheet.getByRole('alert')).toContainText('selection changed');
  await sheet.screenshot({ path: join(evidence, '32-stale.png') });
  expect(await listWorkspaces(request)).toHaveLength(before.length);
  await sheet.getByRole('button', { name: 'Back', exact: true }).click();
  await meet.click();
  await sheet.getByText('Create & assign').click();
  if (!mobile) {
    const status = page.locator('[data-creation-map-status]');
    await status.getByText('Pause').press('Enter');
    const created = (await listWorkspaces(request)).find(w => w.name === 'Shared references')!;
    const changed = await request.post(`/api/workspaces/${created.id}/rename`, {
      data: { name: 'Updated references' }
    });
    expect(changed.ok()).toBeTruthy();
    await status.getByText('Skip animation').press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-workspace-id', created.id);
    await expect(page.locator('.journey-welcome')).toContainText('Updated references');
  } else await expect(page).toHaveURL(/\/shared-references$/);
  await expect(page.locator('.journey-welcome')).toContainText('June');
  expect(await saved()).toEqual(agent);
  expect(await listWorkspaces(request)).toHaveLength(before.length + 1);
});
