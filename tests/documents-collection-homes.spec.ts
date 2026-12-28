import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';
import { textStatementPDF } from './helpers/statement-pdf';

const sandbox = process.env.ORI_COLLECTION_SANDBOX;
test.skip(!sandbox, 'requires an isolated split-profile wt demo');
test('private tag collections follow verified originals across Documents and Home', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(7000);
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
  const receipt = 'Filed/Scan 0042.pdf';
  const manual = 'Studio/Manual.txt';
  const pending = 'Ableton notes.txt';
  const extra = 'Loose.txt';
  const stage = process.env.ORI_COLLECTION_STAGE || 'start';
  async function post(url: string, data: object) {
    const res = await request.post('/api/' + url, { headers: { Origin: baseURL! }, data });
    expect(res.status(), await res.text()).toBe(200);
    return res.json();
  }
  const state = join(base, 'collection-workspace');
  if (stage === 'start') {
    await freshGuidedHQ(request);
    await mkdir(root);
    await mkdir(join(root, 'Filed'));
    await mkdir(join(root, 'Studio'));
    await writeFile(join(root, receipt), textStatementPDF(['FabFilter Pro-Q purchase receipt']));
    await writeFile(join(root, manual), 'A studio manual for equalization');
    await writeFile(join(root, pending), 'Waiting for review');
    await writeFile(join(root, extra), 'Loose file');
    const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
    const quick = async (action: string, fields = {}) =>
      (await post('personal-assistant/everyday-folders', { hq, action, ...fields })).folders.find(
        (f: any) => f.key === 'documents'
      );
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
    await writeFile(state, setup.workspace_id);
  }
  const ws = await readFile(state, 'utf8');
  const tags = (action: string, fields = {}) =>
    post('workspaces/' + ws + '/document-tags', { action, ...fields });
  const list = () => post('workspaces/' + ws + '/document-collections', { action: 'list' });
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  const room = page.locator('dialog.documents-library');
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const shot = async (name: string) => {
    await room.locator('h3').evaluate(e => e.scrollIntoView({ block: 'start' }));
    await page.screenshot({
      animations: 'disabled',
      path: 'tasks/evidence-documents-collection-homes/' + name + '.png'
    });
  };
  await page.goto('/workspaces/documents?mode=map');
  if (stage === 'start' || stage === 'seed') {
    const card = page.locator('#workspaceDocumentsLook');
    await page.locator('[data-cmd-documents-manager]:visible').first().click();
    await card.getByRole('button', { name: 'Documents first look…' }).click();
    await Promise.all([
      page.waitForEvent('load'),
      card.getByRole('button', { name: 'Start first look' }).click()
    ]);
    const options = await tags('options');
    const review = await tags('names', {
      selection: { tokens: options.options.map((o: any) => o.token), subfolders: true },
      revision: options.revision
    });
    const edits = [];
    for (const [path, names] of Object.entries({
      [receipt]: ['Music production', 'Finance', 'Receipts'],
      [manual]: ['Music production', 'Manuals']
    })) {
      const file = review.files.find((f: any) => f.path === path);
      for (const name of names) edits.push({ action: 'add', path, version: file.version, name });
    }
    await tags('change', { reference: review.reference, revision: review.revision, edits });
    expect((await tags('browse')).files.find((f: any) => f.path === pending).tags).toContainEqual(
      expect.objectContaining({ state: 'pending', name: 'Music production' })
    );
  }
  const open = async () => {
    await page.locator('[data-cmd-library]:visible').first().click();
    await room.locator('[data-room=shelves]').click();
    await expect(room).toContainText('From saved tags');
  };
  await open();
  if (['start', 'seed', 'ideas'].includes(stage)) {
    const offer = button('Arthur’s collection ideas');
    await offer.click();
    await expect(room).toContainText('Music production · 2 files');
    await expect(room).not.toContainText(pending);
    await shot('ideas');
    await button('Not now').press('Enter');
    expect((await list()).collections).toHaveLength(0);
    await offer.click();
    await button('Dismiss Finance').click();
    await expect(button('Review Finance')).toHaveCount(0);
    await button('Not now').click();
    await offer.click();
    await room.getByText('Dismissed ideas').click();
    await button('Restore Finance').click();
    await button('Review Music production').click();
    await room.getByLabel('Collection name').fill('Music Production');
    await shot('rule');
    await button('Save to Shelves').click();
    await expect(room).toContainText('Music Production saved to Shelves');
    await button('Review Finance').click();
    await button('Save to Shelves').click();
    await expect(room).toContainText('Finance saved to Shelves');
    await button('Not now').click();
    expect((await list()).collections.map((c: any) => c.members.length)).toEqual([2, 1]);
  }
  const tagDialog = page.locator('dialog.doc-tags');
  if (stage === 'manage') {
    await button('Open Studio receipts · 1 file').click();
  } else {
    const music = button('Open Music Production · 2 files');
    await expect(music).toBeVisible();
    await expect(button('Open Finance · 1 file')).toBeVisible();
    await shot('shelves');
    await music.press('Enter');
    await expect(room).toContainText(manual);
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(pending);
    await expect(room).toContainText('Finance · 1 in common');
    await button('Manuals · 1').click();
    await expect(room).not.toContainText(receipt);
    if (await button('Pin ' + manual).count()) await button('Pin ' + manual).click();
    await expect(button('Unpin ' + manual)).toBeVisible();
    await button('Pinned').click();
    await shot('pinned');
    await button('Manuals · 1').click();
    await button('Recently added').click();
    await expect(room).toContainText('Added ');
    await button('Recently modified').click();
    await expect(room).toContainText('Modified ');
    await button('All files').click();
    await expect(room).toContainText(receipt);
    await shot('home');
    const search = room.getByRole('searchbox', { name: 'Search this collection' });
    await search.fill('0042');
    await button('Receipts · 1').click();
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(manual);
    await button('Include indexed passages').click();
    await expect(room).toContainText('No indexed passages available');
    await shot('search');
    await button('View ' + receipt + ' in Files').click();
    await expect(room).toContainText('Private tags');
    await shot('original');
    await button('Back to collection').click();
    await expect(search).toHaveValue('0042');
    await expect(button('Receipts · 1')).toHaveAttribute('aria-pressed', 'true');
    await button('Clear filters').click();
    await search.fill('studio/');
    await button('View ' + manual + ' in Files').click();
    await button('Preview original').click();
    await expect(room).toContainText('A studio manual for equalization');
    await button('Back to collection').click();
    await expect(search).toHaveValue('studio/');
    await button('Back to Shelves').click();
    await button('Open Finance · 1 file').click();
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(manual);
    async function combine() {
      await tagDialog.getByRole('button', { name: 'Music production', exact: true }).click();
      await tagDialog.getByRole('button', { name: 'Receipts', exact: true }).click();
      await expect(tagDialog).toContainText('1 saved match');
      await tagDialog.getByRole('button', { name: 'Save as collection' }).click();
      await expect(room.getByLabel('Match tags')).toHaveValue('all');
      await expect(room).toContainText('1 file matches');
    }
    await page.goto('/?view=tree');
    const rootRow = page.locator('[data-tree-row="' + ws + '"]');
    if ((await rootRow.getAttribute('aria-expanded')) === 'false')
      await rootRow.locator('[data-tree-toggle]').click();
    await page
      .locator('[data-tree-row^="' + ws + '/l/"]')
      .getByText('Find by tag')
      .click();
    await combine();
    await shot('home-files');
    await page.goto('/workspaces/documents?mode=files');
    await page.locator('.wf-tree').getByText('Find by tag').click();
    await combine();
    await room.getByLabel('Collection name').fill('Studio receipts');
    await room.getByLabel('Match tags').selectOption('any');
    await expect(room).toContainText('2 files match');
    await shot('any');
    await room.getByLabel('Match tags').selectOption('all');
    await button('Save to Shelves').click();
    await expect(room.getByRole('heading', { name: 'Studio receipts' })).toBeVisible();
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(manual);
  }
  await button('Edit rule').click();
  await room.getByLabel('Match tags').selectOption('any');
  await expect(room).toContainText('Gained · 1');
  await expect(room).toContainText(manual);
  await shot('rule-change');
  await room.getByLabel('Collection name').fill('Studio records');
  await button('Save changes').click();
  await expect(room.getByRole('heading', { name: 'Studio records' })).toBeVisible();
  await button('Edit rule').click();
  await room.getByLabel('Match tags').selectOption('all');
  await expect(room).toContainText('Lost · 1');
  await button('Cancel').click();
  await button('Undo save · Studio receipts').click();
  await expect(room.getByRole('heading', { name: 'Studio receipts' })).toBeVisible();
  await button('View ' + receipt + ' in Files').click();
  await room
    .locator('.doc-tag-preview > div')
    .filter({ hasText: 'Music production' })
    .getByText('Remove', { exact: true })
    .click();
  await tagDialog.getByText('Apply changes').click();
  await expect(room).toContainText('No accessible files match');
  expect((await list()).collections.map((c: any) => c.members.length)).toEqual([1, 1, 0]);
  await shot('tag-removed');
  await button('Back to Shelves').click();
  await button('Open Finance · 1 file').click();
  await button('View ' + receipt + ' in Files').click();
  await button('Review tags').click();
  await tagDialog.getByRole('button', { name: 'Undo', exact: true }).click();
  await tagDialog.getByRole('button', { name: 'Confirm undo' }).click();
  await expect(tagDialog).toContainText('Review by tag');
  await page.keyboard.press('Escape');
  expect((await list()).collections.map((c: any) => c.members.length)).toEqual([2, 1, 1]);
  await button('Back to Shelves').click();
  await button('Open Music Production · 2 files').click();
  await button('Manage files').click();
  await button('Exclude ' + receipt).click();
  await expect(room).not.toContainText(receipt);
  await button('Manage files').click();
  await shot('exceptions');
  await button('Include ' + extra).click();
  await expect(room).toContainText('Included manually');
  await expect(room).toContainText(extra);
  await expect(room).not.toContainText(receipt);
  await expect(button('Unpin ' + manual)).toBeVisible();
  await shot('manual');
  await button('Remove collection').click();
  await button('Remove from Shelves').click();
  await expect(button('Undo removal · Music Production')).toBeVisible();
  expect((await list()).collections.map((c: any) => c.name)).toEqual([
    'Finance',
    'Studio receipts'
  ]);
  await shot('removed');
  await button('Undo removal · Music Production').click();
  await expect(room).toContainText('Included manually');
  await expect(button('Unpin ' + manual)).toBeVisible();
  expect(errors).toEqual([]);
});
