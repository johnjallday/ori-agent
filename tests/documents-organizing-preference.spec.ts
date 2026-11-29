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
  await confirmReviewedCreation(page);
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
  await page
    .getByRole('button', { name: /Documents Manager: Your first look is ready/ })
    .press('Enter', { timeout: 60000 });
  await expect(page.locator('.folder-agent-card--report:visible')).toBeVisible();
  const chatClose = page.getByRole('button', { name: 'Close personal assistant' });
  if (await chatClose.isVisible()) await chatClose.click();
  const cue = page.getByRole('button', { name: /Documents Manager: Tell me how you organize/ });
  await cue.press('Enter');
  const question = dialog.getByLabel(/The report showed a folder called “Clients”/);
  await expect(question).toBeFocused();
  await dialog.screenshot({ path: join(evidence, 'question-desktop.png') });
  await dialog.getByRole('button', { name: 'I don’t have a system yet' }).click();
  await expect(dialog.getByLabel(/how do you look for it/)).toBeFocused();
  await dialog.getByRole('button', { name: 'Not now', exact: true }).click();
  await page.reload();
  await expect(manager).toBeVisible();
  await expect(cue).toBeHidden();
  await manager.click();
  await dialog.getByRole('button', { name: 'Tell me how you organize' }).click();
  await expect(question).toBeFocused();
  expect(starts).toHaveLength(1);
  expect(await readFile(proposal, 'utf8')).toBe('Synthetic fixture; do not read.');
});
