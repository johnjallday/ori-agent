import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, stat, utimes, writeFile } from 'node:fs/promises';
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
  const restart = process.env.ORI_TAG_STAGE === 'restart';
  const original = join(root, 'Filed/Scan 0042.pdf');
  const excluded = join(root, 'Filed/Private/Secret receipt.txt');
  const attribute = 'com.apple.metadata:_kMDItemUserTags';
  const baseline = join(base, 'tagging-originals.json');
  const sentinel = new Date('2001-01-02T00:00:00Z');
  async function snapshot() {
    const originals = [];
    for (const path of (await readdir(root, { recursive: true })).sort()) {
      const file = join(root, path);
      expect(await realpath(file)).toBe(file);
      if ((await stat(file)).isFile()) {
        const bytes = (await readFile(file)).toString('base64');
        const tags = execFileSync('/usr/bin/xattr', ['-lx', file], { encoding: 'utf8' });
        originals.push({ path, bytes, tags });
      }
    }
    return JSON.stringify(originals);
  }
  if (!restart) {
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
    execFileSync('/usr/bin/xattr', [
      '-w',
      attribute,
      '<plist version="1.0"><array><string>Synthetic</string></array></plist>',
      original
    ]);
    const before = await snapshot();
    expect(before).toContain(attribute);
    await writeFile(baseline, before);
    await utimes(excluded, sentinel, (await stat(excluded)).mtime);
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
  const listing: boolean[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/folder-manager-look'))
      listing.push(r.postDataJSON().local_only);
    if (r.method() === 'POST' && r.url().endsWith('/document-tags'))
      calls.push(r.postDataJSON().action);
  });
  page.on('pageerror', error => console.log(error.stack));
  const shot = (name: string) =>
    page.screenshot({
      animations: 'disabled',
      path: 'tasks/evidence-documents-tagging/' + name + '.png'
    });
  const manager = page.locator('[data-cmd-documents-manager]:visible').first();
  const card = page.locator('#workspaceDocumentsLook');
  const dialog = page.locator('dialog.doc-tags');
  const mobile = async (name: string, panel = dialog) => {
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('html').evaluate(el => el.setAttribute('data-bs-theme', 'dark'));
    await expect(panel).toBeVisible();
    await expect
      .poll(() => panel.evaluate(el => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    if (name === 'preview') {
      const action = panel.getByRole('button', { name: 'Dismiss' }).last();
      await action.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await action.click({ trial: true });
    }
    await shot(name + '-dark-mobile');
    await page.locator('html').evaluate(el => el.setAttribute('data-bs-theme', 'light'));
    await page.setViewportSize(size);
  };
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  if (!restart) {
    await page.goto('/workspaces/documents?mode=map');
    await manager.click();
    await card.getByRole('button', { name: 'Documents first look…' }).click();
    await Promise.all([
      page.waitForEvent('load'),
      card.getByRole('button', { name: 'Start first look' }).click()
    ]);
    await manager.click();
    await card.getByRole('button', { name: 'More options' }).click();
    await card.getByText('Tags', { exact: true }).click();
    await expect(card).toContainText('Find related files');
    expect(listing).toEqual([true]);
    await shot('introduction');
    await card.getByText('Explore tags', { exact: true }).click();
    await expect(dialog).toContainText('Top-level names');
    await expect(dialog).not.toContainText('Scan 0042');
    await button('Not now').focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(calls).toEqual(['options']);
    await card.getByText('Explore tags', { exact: true }).click();
    await dialog.getByRole('checkbox', { name: /Filed/ }).check();
    await dialog.getByRole('checkbox', { name: /Studio/ }).check();
    await dialog.getByRole('checkbox', { name: /Untitled/ }).check();
    await dialog.getByRole('checkbox', { name: /Include subfolders/ }).check();
    await dialog.getByRole('textbox').fill('Filed/Private');
    await shot('selection');
    await mobile('selection');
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
    await expect(dialog).toContainText('AI declined');
    await expect(dialog).toContainText('Receipts');
    expect(calls.filter(a => ['text', 'ai'].includes(a))).toEqual(['text']);
    await shot('local');
    const tagGroup = (name: string) =>
      dialog.locator('details').filter({ has: page.locator('summary strong', { hasText: name }) });
    await tagGroup('Music production').locator('summary').click();
    await shot('group');
    await mobile('group');
    await tagGroup('Music production').getByText('Accept selected').click();
    await expect(button('Check changes · 2 files')).toBeVisible();
    await tagGroup('Music production').locator('summary').click();
    await tagGroup('Music production').getByText('Leave pending').click();
    await expect(dialog).toContainText('Review by tag');
    await expect(button('Check changes · 2 files')).toHaveCount(0);
    await tagGroup('Music production').locator('summary').click();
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
    await mobile('confirm');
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
  if (!restart) {
    await page.goto('/workspaces/documents?mode=files');
    await expand(page.locator('.wf-tree [data-key*="/l/"]'));
    await expand(row('ld', 'Filed'));
    const receipt = row('lf', 'Filed/Scan 0042.pdf');
    await expect(receipt).toContainText('Music production');
    await expect(receipt).toContainText('Suggested');
    for (const action of ['Add to selected', 'Remove from selected']) {
      await page.locator('.wf-tree').getByRole('button', { name: 'Edit tags' }).click();
      for (const name of ['Untitled.txt', 'Filed/Scan 0042.pdf'])
        await dialog.getByRole('checkbox', { name }).check();
      await dialog.getByLabel('Tag name').fill('Equipment');
      await button(action).click();
      await expect(dialog).toContainText('Change tags on 2 files?');
      if (action.startsWith('Add')) await shot('bulk-editor');
      await button('Apply changes').click();
      await expect(dialog).toHaveCount(0);
      if (action.startsWith('Add')) {
        await expect(row('lf', 'Untitled.txt')).toContainText('Equipment');
        await shot('bulk');
      } else await expect(row('lf', 'Untitled.txt')).not.toContainText('Equipment');
    }
    await receipt.locator('span').filter({ hasText: 'Scan 0042.pdf' }).click();
    await expect(preview).toContainText('Local text · page 1');
    await shot('files');
    await mobile('preview', preview);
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
  await mobile('music');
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
  await card.getByRole('button', { name: 'More options' }).click();
  await card.getByText('Tags', { exact: true }).click();
  await card.getByText('Review tags', { exact: true }).click();
  await expect(dialog).toContainText('Studio purchases');
  await expect(
    dialog.locator('summary strong').filter({ hasText: 'Software licenses' })
  ).toHaveCount(0);
  await shot('resumed');
  if (restart) {
    const undo = async () => {
      await button('Undo').click();
      await button('Confirm undo').click();
      await expect(dialog).toContainText('Review by tag');
    };
    await undo();
    await expect(
      dialog.locator('summary strong').filter({ hasText: 'Software licenses' })
    ).toHaveCount(1);
    await shot('undo-dismissal');
    await undo();
    await expect(dialog).toContainText('Receipts');
    await expect(dialog).not.toContainText('Studio purchases');
    await shot('undo-correction');
    await undo();
    await expect(dialog).toContainText('Equipment');
    await undo();
    await expect(dialog).not.toContainText('Equipment');
    await undo();
    await expect(dialog.getByRole('heading', { name: 'Saved tags' })).toHaveCount(0);
    await expect(dialog).toContainText('Suggested tags');
    await expect(dialog).toContainText('Music production');
    await expect(button('Undo')).toHaveCount(0);
    await shot('undo-batch');
  }
  expect(calls.filter(a => ['names', 'text', 'offer-ai', 'ai'].includes(a))).toEqual(
    restart ? [] : ['names', 'text']
  );
  expect((await stat(excluded)).atimeMs).toBe(sentinel.getTime());
  expect(await snapshot()).toBe(await readFile(baseline, 'utf8'));
  if (!restart) {
    await utimes(excluded, sentinel, (await stat(excluded)).mtime);
  } else {
    await button('Choose files').click();
    await dialog.getByRole('checkbox', { name: /^Trips Folder$/ }).check();
    await button('Check selection').click();
    await button('Review filenames').click();
    await expect(dialog).toContainText('0 filenames');
    await expect(dialog).toContainText('skipped');
    await expect(dialog).not.toContainText('FabFilter');
    await shot('empty-selection');
    // Simulate the new stat response returned when Finder replaces an
    // already previewed document, leaving the originals untouched.
    await page.goto('/workspaces/documents?mode=files');
    await expand(page.locator('.wf-tree [data-key*="/l/"]'));
    await expand(row('ld', 'Studio'));
    await row('lf', 'Studio/FabFilter manual.txt')
      .locator('span')
      .filter({ hasText: 'FabFilter manual.txt' })
      .click();
    await expect(preview).toContainText('Add tag');
    await page.route('**/document-tags', async route => {
      if (route.request().method() !== 'POST' || route.request().postDataJSON().action !== 'rows')
        return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      for (const file of json.files) file.file_stamp = 'replaced';
      await route.fulfill({ response, json });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(preview).toContainText('Refresh Files');
    await expect(preview).not.toContainText('Add tag');
    await shot('stale-preview');
    // The tree and preview refresh independently on focus. Let both finish
    // the simulated replacement response before Playwright closes the page.
    await page.unrouteAll({ behavior: 'wait' });
  }
});
