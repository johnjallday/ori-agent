import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { textStatementPDF } from './helpers/statement-pdf';

const sandbox = process.env.ORI_TAG_SANDBOX;
test.skip(!sandbox, 'requires a fresh split-profile wt demo');
test('private tags connect two originals without indexing or AI', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(8000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    'worktree=' + (await realpath('.'))
  );
  const home = join(base, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  const root = join(home, 'Documents');
  const mode = process.env.ORI_TAG_STAGE;
  if (!mode || mode === 'setup') {
    await freshGuidedHQ(request);
    await mkdir(root);
    for (const dir of ['Filed', 'Studio', 'Filed/Private', 'Trips', 'Trips 2026', 'Trips 2027'])
      await mkdir(join(root, dir));
    await writeFile(
      join(root, 'Filed/Scan 0042.pdf'),
      textStatementPDF(['FabFilter Pro-Q purchase receipt', 'Audio plug-in license'])
    );
    await writeFile(join(root, 'Studio/FabFilter manual.txt'), 'FabFilter manual');
    await writeFile(join(root, 'Filed/Private/Secret receipt.txt'), 'Do not read');
    await writeFile(join(root, 'Untitled.txt'), 'unknown');
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
    async function quick(action: string, fields = {}) {
      const response = await request.post('/api/personal-assistant/everyday-folders', {
        headers: { Origin: baseURL! },
        data: { hq, action, ...fields }
      });
      expect(response.status(), await response.text()).toBe(200);
      return (await response.json()).folders.find((f: any) => f.key === 'documents');
    }
    const review = await quick('review');
    const setup = await quick('setup', { selected: { documents: review.review } });
    const row = await quick('hire', {
      hires: {
        documents: {
          name: 'Arthur',
          character: setup.character,
          workspace_id: setup.workspace_id,
          review: setup.hire_review
        }
      }
    });
    expect(row.manager).toBe('Arthur');
  }
  await installLocalCdn(page);
  const calls: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/document-tags'))
      calls.push(r.postDataJSON().action);
  });
  page.on('pageerror', error => console.log(error.message));
  const shot = (name: string) =>
    page.screenshot({ path: 'tasks/evidence-documents-tagging/' + name + '.png' });
  const manager = page.locator('[data-cmd-documents-manager]:visible').first();
  const card = page.locator('#workspaceDocumentsLook');
  const dialog = page.locator('dialog.doc-tags');
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  if (mode !== 'files' && mode !== 'home' && mode !== 'restart') {
    await page.goto('/workspaces/documents?mode=map');
    await manager.click();
    if (!mode || mode === 'setup') {
      await card.getByRole('button', { name: 'Documents first look…' }).click();
      await Promise.all([
        page.waitForEvent('load'),
        card.getByRole('button', { name: 'Start first look' }).click()
      ]);
      await manager.click();
    }
    await expect(card).toContainText('Find related files');
    await shot('introduction');
    await card.getByText('Explore tags', { exact: true }).click();
    await expect(dialog).toContainText('Top-level names');
    await expect(dialog).not.toContainText('Scan 0042');
    await button('Not now').click();
    expect(calls).toEqual(['options']);
    await card.getByText('Explore tags', { exact: true }).click();
    await dialog.getByRole('checkbox', { name: /Filed/ }).check();
    await dialog.getByRole('checkbox', { name: /Studio/ }).check();
    await dialog.getByRole('checkbox', { name: /Untitled/ }).check();
    await dialog.getByRole('checkbox', { name: /Include subfolders/ }).check();
    await dialog.getByRole('textbox').fill('Filed/Private');
    await shot('selection');
    await button('Check selection').click();
    await expect(dialog).toContainText('Filed/Private');
    await shot('scope');
    await button('Review filenames').click();
    await expect(dialog).toContainText('3 filenames');
    await expect(dialog).toContainText('Music production');
    await expect(dialog).not.toContainText('Secret receipt');
    await expect(dialog).not.toContainText('Receipts');
    await shot('names');
    await button('Review local text').click();
    await expect(dialog).toContainText('Filed/Scan 0042.pdf');
    await expect(dialog).not.toContainText('Filed/Private');
    await shot('text-approval');
    await button('Read text once').click();
    await expect(dialog).toContainText('Local text · page 1');
    await expect(dialog).toContainText('Receipts');
    await expect(dialog).not.toContainText('Secret receipt');
    await button('No AI').click();
    await expect(dialog).toContainText('Receipts');
    expect(calls.filter(a => ['text', 'ai'].includes(a))).toEqual(['text']);
    await shot('local');
    const tagGroup = (name: string) =>
      dialog.locator('details').filter({ has: page.locator('summary strong', { hasText: name }) });
    await tagGroup('Music production').locator('summary').click();
    await shot('group');
    await tagGroup('Music production').getByText('Accept selected').click();
    await expect(button('Check changes · 2 files')).toBeVisible();
    await tagGroup('Receipts').locator('summary').click();
    await tagGroup('Receipts').getByText('Accept selected').click();
    await expect(dialog).toContainText('3 choices on 2 files');
    await button('Pause review').click();
    await card.getByText('Review tags', { exact: true }).click();
    await expect(dialog).toContainText('3 choices on 2 files');
    await button('Check changes · 2 files').click();
    await expect(dialog.locator('article')).toHaveCount(3);
    await shot('confirm');
    await button('Apply changes').click();
    await expect(dialog).toContainText('Last change · 2 files');
    await expect(dialog).toContainText('Saved tags');
    await expect(dialog).toContainText('Suggested tags');
    await shot('receipt');
  }
  const preview = page.locator('.wf-preview .doc-tag-preview');
  const row = (kind: string, path: string) =>
    page.locator('.wf-tree [data-key*="/' + kind + '/"][data-key$="/' + path + '"]');
  const expand = async (entry: ReturnType<typeof row>) => {
    await entry.first().waitFor();
    if ((await entry.first().getAttribute('aria-expanded')) === 'false')
      await entry.first().click();
  };
  if (mode !== 'home' && mode !== 'restart') {
    await page.goto('/workspaces/documents?mode=files');
    await expand(page.locator('.wf-tree [data-key*="/l/"]'));
    await expand(row('ld', 'Filed'));
    const receipt = row('lf', 'Filed/Scan 0042.pdf');
    await expect(receipt).toContainText('Music production');
    await expect(receipt).toContainText('Suggested');
    await receipt.locator('span').filter({ hasText: 'Scan 0042.pdf' }).click();
    await expect(preview).toContainText('Local text · page 1');
    await shot('files');
    const receiptTag = preview.locator(':scope > div').filter({ hasText: 'Receipts' });
    await receiptTag.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByLabel('Tag name').fill('Studio purchases');
    await button('Check changes').click();
    await button('Apply changes').click();
    await expect(preview).toContainText('Studio purchases');
    await preview
      .locator(':scope > div')
      .filter({ hasText: 'Software licenses' })
      .getByText('Dismiss')
      .click();
    await button('Apply changes').click();
    await expect(preview).not.toContainText('Software licenses');
    await shot('preview');
  }
  await page.goto('/workspaces/documents?mode=files');
  const source = page.locator('.wf-tree [data-key*="/l/"]').first();
  await source.waitFor();
  const key = await source.getAttribute('data-key');
  const [ws, , dir] = key!.split('/');
  const homeRow = (suffix = '') => page.locator('[data-tree-row="' + ws + suffix + '"]');
  await page.goto('/?view=tree');
  const open = async (suffix: string) => {
    const current = homeRow(suffix);
    await current.waitFor();
    if ((await current.getAttribute('aria-expanded')) === 'false')
      await current.locator('[data-tree-toggle]').click();
  };
  await open('');
  await open('/l/' + dir);
  await open('/ld/' + dir + '/Filed');
  const homeReceipt = homeRow('/lf/' + dir + '/Filed/Scan 0042.pdf');
  await expect(homeReceipt).toContainText('Music production');
  await homeReceipt.locator('.cockpit-tree-name').click();
  const pane = page.locator('#cockpitTreePane .doc-tag-preview');
  await expect(pane).toContainText('Studio purchases');
  await expect(pane).not.toContainText('Software licenses');
  await shot('home-files');
  await pane.getByRole('button', { name: '✓ Music production', exact: true }).click();
  await expect(dialog).toContainText('2 saved matches');
  await expect(dialog).toContainText('Filed/Scan 0042.pdf');
  await expect(dialog).toContainText('Studio/FabFilter manual.txt');
  await expect(dialog).not.toContainText('Secret receipt');
  await shot('music');
  await button('Studio purchases').click();
  await expect(dialog).toContainText('1 saved match');
  await dialog.getByText('No saved tags', { exact: true }).first().click();
  await expect(dialog).toContainText('Untitled.txt');
  await dialog.getByText('Hide suggestions', { exact: true }).click();
  await expect(dialog).not.toContainText('Suggested ·');
  await shot('untagged');
  await page.keyboard.press('Escape');
  await expect(pane).toContainText('Studio purchases');
  await page.goto('/workspaces/documents?mode=map');
  await manager.click();
  await card.getByText('Review tags', { exact: true }).click();
  await expect(dialog).toContainText('Studio purchases');
  await expect(
    dialog.locator('summary strong').filter({ hasText: 'Software licenses' })
  ).toHaveCount(0);
  await shot('resumed');
  if (mode === 'home') expect(calls.filter(a => ['names', 'text', 'ai'].includes(a))).toEqual([]);
});
