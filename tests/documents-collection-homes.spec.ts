import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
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
  const extra = 'Loose.bin';
  const stage = process.env.ORI_COLLECTION_STAGE || 'start';
  expect(['start', 'restart']).toContain(stage);
  const baseline = join(base, 'originals.json');
  async function originals() {
    const result = [];
    for (const rel of [receipt, manual, pending, extra]) {
      const path = join(root, rel);
      expect(await realpath(path)).toBe(path);
      result.push([
        rel,
        (await readFile(path)).toString('base64'),
        execFileSync('/usr/bin/xattr', ['-lx', path], { encoding: 'utf8' })
      ]);
    }
    return JSON.stringify(result);
  }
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
    execFileSync('/usr/bin/xattr', [
      '-w',
      'com.apple.metadata:_kMDItemUserTags',
      '<plist version="1.0"><array><string>Synthetic</string></array></plist>',
      join(root, receipt)
    ]);
    await writeFile(baseline, await originals());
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
  expect(await originals()).toBe(await readFile(baseline, 'utf8'));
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
  const matrix = async (name: string) => {
    const size = page.viewportSize()!;
    for (const width of [390, 1280])
      for (const theme of ['dark', 'light']) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 940 });
        await page
          .locator('html')
          .evaluate((el, value) => el.setAttribute('data-bs-theme', value), theme);
        await expect
          .poll(() => room.evaluate(el => el.scrollWidth - el.clientWidth))
          .toBeLessThanOrEqual(1);
        await shot(name + '-' + width + '-' + theme);
      }
    await page.setViewportSize(size);
  };
  const activity: string[] = [];
  page.on('request', r => {
    if (r.method() !== 'POST') return;
    const url = new URL(r.url()).pathname;
    if (
      url.endsWith('/document-collections') ||
      url.endsWith('/document-tags') ||
      url.endsWith('/file-search/library')
    )
      activity.push(url.split('/').at(-1) + '/' + r.postDataJSON().action);
    else if (/preview|scan|agent-chat|folder-manager-look|index|ask|chat\/send/.test(url))
      activity.push(url);
  });
  await page.goto('/workspaces/documents?mode=map');
  if (stage === 'start') {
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
    // Narrow First look before the later Files edit. Neither collection
    // membership nor Undo for the Filed receipt should depend on it.
    const next = await tags('options');
    const limited = await tags('names', {
      selection: {
        tokens: next.options.filter((o: any) => o.name !== 'Filed').map((o: any) => o.token),
        subfolders: true
      },
      revision: next.revision
    });
    expect(limited.files.map((f: any) => f.path)).not.toContain(receipt);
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
  if (stage === 'start') {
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
  if (stage === 'start') {
    const music = button('Open Music Production · 2 files');
    await expect(music).toBeVisible();
    await expect(button('Open Finance · 1 file')).toBeVisible();
    await matrix('shelves');
    activity.length = 0;
    await music.press('Enter');
    await expect(room).toContainText(manual);
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(pending);
    await expect(room).toContainText('Finance · 1 in common');
    await button('Manuals · 1').click();
    await expect(room).not.toContainText(receipt);
    await expect(room).not.toContainText('Added date unknown');
    expect(activity).toEqual(['document-collections/list']);
    await button('Pin ' + manual).click();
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
    await matrix('home');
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
    await matrix('any');
    await room.getByLabel('Match tags').selectOption('all');
    await button('Save to Shelves').click();
    await expect(room.getByRole('heading', { name: 'Studio receipts' })).toBeVisible();
    await expect(room).toContainText(receipt);
    await expect(room).not.toContainText(manual);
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
    expect(await originals()).toBe(await readFile(baseline, 'utf8'));
    expect(errors).toEqual([]);
    return;
  }
  // Second invocation, same isolated profile, freshly started process.
  const music = button('Open Music Production · 2 files');
  const shelves = () => room.locator('[data-room=shelves]').click();
  await music.click();
  await expect(room).toContainText('Included manually');
  await expect(button('Unpin ' + manual)).toBeVisible();
  await expect(room).not.toContainText(receipt);
  const before = await list();
  expect(before.collections.map((c: any) => c.members.length)).toEqual([2, 1, 1]);
  expect(before.collections[2].any).toBe(false);
  expect(before.collections[2].tags.sort()).toEqual(['Music production', 'Receipts']);
  await shot('restart');
  const access = async () => {
    await room.locator('[data-room=desk]').click();
    await button('Folder access').click();
  };
  await access();
  const sources = async () =>
    (await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })).json();
  if (!(await sources())?.length) {
    await button('Review Documents filename access').click();
    await button('Allow filenames').click();
  }
  await expect.poll(async () => (await sources())[0]?.state).toBe('ready');
  await access();
  await room.locator('summary').first().click();
  await button('Approve local indexing').click();
  await expect(room).toContainText('Last check');
  await shelves();
  await music.click();
  const search = room.getByRole('searchbox', { name: 'Search this collection' });
  await search.fill('equalization');
  await expect(room.locator('.tag-home article')).toHaveCount(0);
  await button('Include indexed passages').click();
  await expect(room).toContainText('1 of 2 files');
  await expect(room.locator('blockquote')).toContainText('A studio manual for equalization');
  await shot('mixed');
  await button('Clear filters').click();
  for (const [start, back] of [
    ['Edit rule', 'Cancel'],
    ['Manage files', 'Back to collection']
  ]) {
    await button(start).click();
    await button(back).click();
    await expect(search).toHaveValue('');
    await expect(room.locator('blockquote')).toHaveCount(0);
    await expect(room).toContainText('Passages use existing Library access only.');
  }
  // Hold an authorized response while another window excludes the manual.
  // Releasing it must not put its evidence back on the page.
  const current = await list();
  const id = current.collections[0].id;
  const version = current.files.find((f: any) => f.path === manual).version;
  let release!: () => void;
  const resume = new Promise<void>(resolve => {
    release = resolve;
  });
  let ready!: () => void;
  const held = new Promise<void>(resolve => {
    ready = resolve;
  });
  await page.route(
    '**/document-collections',
    async route => {
      const response = await route.fetch();
      ready();
      await resume;
      await route.fulfill({ response });
    },
    { times: 1 }
  );
  await search.fill('equalization');
  await button('Include indexed passages').click();
  await held;
  const endpoint = 'workspaces/' + ws + '/document-collections';
  const changed = await post(endpoint, {
    action: 'exclude',
    id,
    version,
    revision: current.revision
  });
  const fresh = page.waitForResponse(r => r.url().endsWith('/document-collections'));
  await page.evaluate(() => {
    const channel = new BroadcastChannel('ori-document-tags');
    channel.postMessage('changed');
    channel.close();
  });
  await fresh;
  await expect(room).toContainText('No indexed passages available');
  const oldReply = page.waitForResponse(r => r.url().endsWith('/document-collections'));
  release();
  expect((await (await oldReply).json()).search.hits[version].text).toContain('equalization');
  await page.evaluate(
    () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expect(room.locator('blockquote')).toHaveCount(0);
  await expect(room).not.toContainText(manual);
  await post(endpoint, { action: 'undo', id, revision: changed.revision });
  await access();
  await room.locator('summary').first().click();
  await room.getByRole('textbox', { name: /Excluded subfolders/ }).fill('Studio');
  await button('Apply and check again').click();
  await expect(room).toContainText('Last check');
  await shelves();
  await button('Open Music Production · 1 file').click();
  await expect(room).not.toContainText(manual);
  await expect(room).not.toContainText('Manuals');
  await search.fill('equalization');
  await button('Include indexed passages').click();
  await expect(room).toContainText('No indexed passages available');
  await expect(room.locator('blockquote')).toHaveCount(0);
  await shot('excluded');
  await access();
  await room.locator('summary').first().click();
  await button('Remove content access').click();
  await expect(room).toContainText('Filenames only');
  await shelves();
  await music.click();
  await search.fill('equalization');
  await button('Include indexed passages').click();
  await expect(room).toContainText('No indexed passages available');
  await expect(room.locator('blockquote')).toHaveCount(0);
  await button('Clear filters').click();
  await button('Unpin ' + manual).waitFor();
  const target = join(root, manual);
  const old = join(base, 'saved-original.txt');
  await rename(target, old);
  try {
    await writeFile(target, 'A studio manual for equalization', { flag: 'wx' });
    await button('View ' + manual + ' in Files').click();
    await expect(room).toContainText('Original unavailable');
    await button('Back to collection').click();
    await expect(room).toContainText('1 unavailable');
    await expect(room).not.toContainText(manual);
    await shot('replacement');
  } finally {
    await rename(old, target);
  }
  await shelves();
  await music.click();
  await expect(button('Unpin ' + manual)).toBeVisible();
  await button('Remove collection').click();
  await button('Remove from Shelves').click();
  await expect(button('Undo removal · Music Production')).toBeVisible();
  expect((await list()).collections.map((c: any) => c.name)).toEqual([
    'Finance',
    'Studio receipts'
  ]);
  const removed = await list();
  expect(removed.files.map((f: any) => [f.path, f.tags])).toEqual(
    before.files.map((f: any) => [f.path, f.tags])
  );
  expect(await originals()).toBe(await readFile(baseline, 'utf8'));
  await shot('removed');
  await button('Undo removal · Music Production').click();
  await expect(room).toContainText('Included manually');
  await expect(button('Unpin ' + manual)).toBeVisible();
  expect(errors).toEqual([]);
});
