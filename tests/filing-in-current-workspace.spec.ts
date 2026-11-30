import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { drawer, seedWorkspace } from './helpers/operate-ori';
import { clearBlockingModals } from './helpers/onboarding';
import { talkToPersonalAssistant } from './helpers/assistant-recipient';

test('Album release: ask for Filing in place', async ({ page, request }) => {
  const sandbox = process.env.ORI_FILING_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh isolated demo server (split profile)');
  expect(basename(await realpath(sandbox!))).toMatch(/^ori-demo\./);
  expect((await readFile(join(sandbox!, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath(process.cwd())}`
  );
  const evidence = join('tasks', 'evidence-filing-in-current-workspace');
  await mkdir(evidence, { recursive: true });
  await installLocalCdn(page);
  const post = async (url: string, data = {}) => {
    const response = await request.post(url, { data });
    expect(response.ok(), await response.text()).toBe(true);
    return response;
  };
  await post('/api/onboarding/skip');
  await post('/api/settings/workspace-root', { workspace_root: '' });
  let pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  if (!pa.assistant_id)
    pa = (
      await (
        await post('/api/personal-assistant/hire', {
          request_id: 'filing-here-hire',
          if_version: pa.state_version || 0,
          display_name: 'Atlas',
          mandate: 'Help me plan.',
          focus_areas: ['plan_my_day']
        })
      ).json()
    ).personal_assistant;
  if (!pa.hq_workspace_id)
    await post('/api/personal-assistant/hq', {
      request_id: 'filing-here-hq',
      if_version: pa.state_version,
      name: 'My HQ',
      timezone: 'UTC'
    });
  const ws = await seedWorkspace(request, 'Album release');
  const base = `/api/workspaces/${ws.id}`;
  await post(base + '/notes', { name: 'Track list', content: 'Side A: First Light' });
  await post(base + '/tickets', { title: 'Send release to mastering', state: 'backlog' });
  const get = async (path: string) => (await request.get(base + path)).json();
  const beforeNotes = (await get('/notes')).notes;
  const beforeTickets = (await get('/tickets')).tickets;
  expect((await get('')).agent_count).toBe(0);
  const url = `/workspaces/${ws.folder_slug}?view=details`;
  const panel = page.locator('#personalAssistantPanel');
  const offer = page.locator('#homeAssistantConversation [data-message-role="assistant"]').last();
  const ask = async () => {
    await drawer(page).open();
    await talkToPersonalAssistant(page);
    await panel.locator('#personalAssistantInput').fill('Help me organize incoming files here.');
    await panel.locator('#personalAssistantSend').click();
    await expect(offer).toContainText('Album release');
  };
  await page.goto(url);
  await expect(
    page.getByRole('dialog', { name: 'Hire a Commander for this workspace?' })
  ).toBeVisible();
  await clearBlockingModals(page);
  await ask();
  await expect(offer.getByRole('button', { name: 'Add Filing', exact: true })).toBeVisible();
  await offer.screenshot({ path: join(evidence, '01-add-filing.png') });
  await offer.getByRole('button', { name: 'Not now' }).press('Enter');
  await expect(offer).toContainText('Nothing changed.');
  const catalog = async () =>
    (await (await request.get(base + '/capabilities')).json()).capabilities.find(
      (c: any) => c.definition.id === 'file-janitor'
    );
  expect((await catalog()).installed).toBe(false);

  // In-page navigation can leave the old drawer mounted. Its button must not
  // install into its original project or retarget itself to the next one.
  const other = await seedWorkspace(request, 'Second project');
  const writes: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET' && /\/(capabilities\/file-janitor|file-janitor)\//.test(path))
      writes.push(path);
  });
  await ask();
  await page.evaluate(slug => {
    history.pushState({}, '', `/workspaces/${slug}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, other.folder_slug);
  await offer.getByRole('button', { name: 'Add Filing' }).click();
  await expect(offer).toContainText('no longer verified');
  expect(writes).toEqual([]);
  await page.goto(url);
  await clearBlockingModals(page);
  await ask();
  await offer.getByRole('button', { name: 'Add Filing' }).dblclick();
  const filing = page.getByRole('dialog', { name: 'Filing', exact: true });
  await expect(filing.locator('#fileJanitorPath')).toHaveValue('');
  expect(writes).toEqual([base + '/capabilities/file-janitor/install']);
  const record = (await catalog()).record;
  expect(record.owned_resources || []).toEqual([]);
  await filing.screenshot({ path: join(evidence, '02-added-no-folder.png') });
  await page.goto(url);
  await clearBlockingModals(page);
  await ask();
  const resume = offer.getByRole('button', { name: 'Continue Filing setup' });
  await expect(resume).toBeEnabled();
  await offer.screenshot({ path: join(evidence, '03-continue-setup.png') });
  await resume.press('Enter');
  await expect(filing.locator('#fileJanitorPath')).toHaveValue('');
  expect((await catalog()).record.installed_at).toBe(record.installed_at);
  expect(writes).toHaveLength(1);

  // Link an explicit disposable folder. Linking alone is not a metadata grant.
  const root = join(sandbox!, 'home', 'Release inbox');
  await mkdir(root, { mode: 0o750 });
  const file = join(root, 'Release proof.pdf');
  await writeFile(file, 'Synthetic proof', { mode: 0o600 });
  const old = new Date(Date.now() - 3600000);
  await utimes(file, old, old);
  await post(base + '/directories', { name: 'Release inbox', path: root });
  await page.reload();
  const permissions = filing.getByRole('region', { name: 'Review Filing permissions' });
  await expect(permissions.getByRole('checkbox')).not.toBeChecked();
  const prepared = page.waitForResponse(
    r => r.url().endsWith('/prepare-review') && r.request().method() === 'POST'
  );
  await permissions.getByRole('button', { name: 'Allow filing in Release inbox' }).press('Enter');
  const receipt = (await (await prepared).json()).preparation.result;
  expect(receipt.eligible_count).toBe(1);
  await page.goto(url);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.reload();
  await clearBlockingModals(page);
  const writesBeforeReview = [...writes];
  await ask();
  const review = offer.getByRole('button', { name: 'Open Filing review' });
  await expect(review).toBeEnabled();
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  expect(await offer.evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
  await offer.screenshot({ path: join(evidence, '04-open-review-narrow-dark.png') });
  await review.press('Enter');
  await expect(filing.getByRole('tab', { name: 'Review', exact: true })).toBeVisible();
  await expect(filing).toContainText('Release proof.pdf');
  await filing.screenshot({ path: join(evidence, '05-saved-review.png') });
  expect(
    writes.filter(path => /\/(install|scan|prepare-review|setup|apply|companion)$/.test(path))
  ).toEqual(
    writesBeforeReview.filter(path =>
      /\/(install|scan|prepare-review|setup|apply|companion)$/.test(path)
    )
  );
  expect((await get('/file-janitor/setup-review')).review.result.batch_id).toBe(receipt.batch_id);
  expect((await get('/file-janitor')).status.settings.paused).toBe(true);
  expect((await get('/notes')).notes).toEqual(beforeNotes);
  expect((await get('/tickets')).tickets).toEqual(beforeTickets);
  expect((await get('')).agent_count).toBe(0);
  expect(await readFile(file, 'utf8')).toBe('Synthetic proof');
});
