import { expect, test } from '@playwright/test';
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { confirmReviewedCreation } from './helpers/confirm-reviewed-creation';

const evidence = 'tasks/evidence-documents-manager-organizing-preference';
test('ask about the saved Documents report without starting another look', async ({
  page,
  request
}) => {
  const sandbox = process.env.ORI_INTERVIEW_SANDBOX;
  test.skip(!sandbox || process.env.ORI_DEMO_SPLIT_PROFILE !== '1', 'requires fresh split profile');
  test.setTimeout(180000);
  const base = await realpath(sandbox!);
  expect(dirname(base)).toBe(await realpath(tmpdir()));
  expect(basename(base)).toMatch(/^ori-e2e\./);
  const home = join(base, 'home');
  expect(
    (await (await request.get('/api/settings/workspace-root')).json()).default_workspace_root
  ).toBe(join(home, 'Ori Workspaces'));
  const hq = await freshGuidedHQ(request);
  const model = process.env.ORI_INTERVIEW_MODEL;
  if (model)
    expect(
      (
        await request.post('/api/settings/system-model', { data: { provider: 'claude', model } })
      ).ok()
    ).toBe(true);
  const root = join(home, 'Documents');
  await mkdir(join(root, 'Clients', 'Acme'), { recursive: true });
  const proposal = join(root, 'Acme proposal.pdf');
  await writeFile(proposal, 'Synthetic fixture; do not read.');
  await installLocalCdn(page);
  await page.goto(hq + '?mode=details');
  const suggestion = page.locator('[data-hq-firstvisit]');
  await suggestion.getByRole('button', { name: /Create a workspace from Documents/ }).click();
  await suggestion.getByRole('link', { name: 'Go to Home' }).click();
  await expect(page.locator('#cockpitCreateWorkspaceBtn')).toBeFocused();
  await page.locator('#cockpitCreateWorkspaceBtn').press('Enter');
  await expect(page.locator('#workspaceAnchorPath')).toHaveValue(root);
  await page.locator('#wizardNextBtn').click();
  await page.locator('#wizardNextBtn').click();
  const confirmed = page.waitForResponse(
    r => r.request().method() === 'POST' && /create-operations\/[^/]+\/confirm$/.test(r.url())
  );
  await confirmReviewedCreation(page);
  const { folder } = await (await confirmed).json();
  const api = `/api/workspaces/${folder.id}`;
  const preferences = async () =>
    ((await (await request.get(api + '/memory')).json()).entries || []).filter(
      (e: { provenance: string }) => e.provenance.startsWith('documents-organizing-')
    );
  await page.locator('#toastContainer').getByRole('button', { name: 'Open workspace' }).click();
  const dialog = page.locator('#workspaceDocumentsLook');
  const manager = page.locator('[data-cmd-documents-manager]');
  const starts: string[] = [];
  page.on('request', r => {
    if (r.url().endsWith('/folder-manager-look') && r.method() === 'POST') starts.push(r.url());
  });
  await page
    .getByRole('button', { name: /Documents Manager: Want me to look around/ })
    .press('Enter');
  await dialog.getByRole('button', { name: 'Start first look' }).click();
  const ready = page.getByRole('button', { name: /Documents Manager: Your first look is ready/ });
  await expect(ready).toBeVisible({ timeout: 60000 });
  // A narrow folded cue opens its report directly, even when the desktop
  // balloon has other items. Exercise the durable report after a reload.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await ready.press('Enter');
  await expect(page.locator('.folder-agent-card--report:visible')).toBeVisible();
  const chatClose = page.getByRole('button', { name: 'Close personal assistant' });
  if (await chatClose.isVisible()) await chatClose.click();
  const cue = page.getByRole('button', { name: /Documents Manager: Tell me how you organize/ });
  await cue.press('Enter');
  const question = dialog.getByLabel(/The report showed a folder called “Clients”/);
  await expect(question).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await dialog.screenshot({ path: join(evidence, 'question-desktop.png') });
  await dialog.getByRole('button', { name: 'I don’t have a system yet' }).click();
  await expect(dialog.getByLabel(/how do you look for it/)).toBeFocused();
  // Closing leaves the invitation available. Save must quiet it on its own,
  // without relying on a previous Not now (covered in the Filing journey).
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(cue).toBeVisible();
  await manager.click();
  await dialog.getByRole('button', { name: 'Tell me how you organize' }).click();
  await expect(question).toBeFocused();
  expect(await preferences()).toEqual([]);
  const reopen = async () => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await manager.click();
    await dialog.getByRole('button', { name: 'Tell me how you organize' }).click();
    await expect(question).toBeFocused();
  };
  await question.fill('Finished work only; active proposals stay loose.');
  if (model) {
    const turn = page.waitForResponse(
      r => r.url().endsWith('/documents-preference') && r.request().method() === 'POST'
    );
    await dialog.getByRole('button', { name: 'Reply to Manager' }).click();
    const result = await turn;
    expect(result.status(), result.ok() ? '' : await result.text()).toBe(200);
    const turnReply = await result.json();
    if (turnReply.question) {
      await dialog.getByLabel(turnReply.question).fill('I look at the loose files in Documents.');
      await dialog.getByRole('button', { name: 'Reply to Manager' }).click();
    }
  } else await dialog.getByRole('button', { name: 'Review wording' }).click();
  const wording = dialog.getByLabel('What should I remember?');
  await expect(wording).toHaveValue(/active|finished/i);
  const rule = 'I keep finished work in Clients. Active proposals stay loose.';
  await wording.fill(rule);
  expect(await preferences()).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await dialog.screenshot({ path: join(evidence, 'review-narrow.png') });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toContainText('Saved in workspace Memory');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.reload();
  await expect(manager).toBeVisible();
  await expect(cue).toBeHidden();
  await manager.click();
  const [entry] = await preferences();
  expect(entry.text).toBe(rule);
  // Even in the same installation, the HQ is not this Documents Manager.
  const { status } = await (await request.get('/api/personal-hq/status')).json();
  const other = `/api/workspaces/${status.workspace.id}`;
  expect((await request.get(other + '/documents-preference')).status()).toBe(409);
  expect(await (await request.get(other + '/memory')).text()).not.toContain(rule);
  const freshManagerChat = async (question: string) => {
    const agentName = folder.entry_agent_name || 'Documents Manager';
    const created = await request.post('/api/sessions', {
      data: { title: 'Organizing advice', agent_name: agentName, folder_id: folder.id }
    });
    expect(created.status()).toBe(201);
    const { session } = await created.json();
    const response = await request.post('/api/chat', {
      headers: { 'X-Session-ID': session.id },
      data: {
        agent_name: agentName,
        question,
        route_context: {
          surface: 'workspace_detail',
          workspace_id: folder.id,
          page_path: '/workspaces/' + folder.folder_slug
        }
      }
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).response;
  };
  if (model) {
    const reply = await freshManagerChat('Where does Acme proposal.pdf belong?');
    expect(reply).toMatch(/finish|complete|finaliz/i);
    expect(reply).toMatch(/\?/);
    await writeFile(join(evidence, 'fresh-manager-reply.txt'), reply);
  }
  await reopen();
  await dialog.getByRole('button', { name: 'Edit current preference' }).click();
  await wording.fill('An abandoned correction.');
  await reopen();
  await expect(dialog).toContainText(rule);
  await dialog.getByRole('button', { name: 'Edit current preference' }).click();
  const corrected = 'Clients is for signed work only.';
  const editURL = api + '/memory/entries/' + entry.index;
  expect((await request.put(editURL, { data: { type: 'feedback', text: corrected } })).ok()).toBe(
    true
  );
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toContainText('Save could not be confirmed');
  await reopen();
  await expect(dialog).toContainText(corrected);
  expect((await preferences()).length).toBe(1);
  expect((await request.delete(editURL)).ok()).toBe(true);
  await reopen();
  await expect(dialog.getByRole('button', { name: 'Edit current preference' })).toBeHidden();
  expect(await preferences()).toEqual([]);
  if (model) {
    const reply = await freshManagerChat(
      'What organizing preference have I explicitly saved for Documents?'
    );
    expect(reply).toMatch(/no |not |haven.t|none|don.t|isn.t/i);
    expect(reply).not.toMatch(/signed work|active proposals stay loose|<function_calls>|<invoke /i);
    await writeFile(join(evidence, 'after-forget.txt'), reply);
  }
  expect(starts).toHaveLength(1);
  expect(await readFile(proposal, 'utf8')).toBe('Synthetic fixture; do not read.');
});
