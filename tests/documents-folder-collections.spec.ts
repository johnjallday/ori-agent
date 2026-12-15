import { expect, test } from '@playwright/test';
import { mkdir, readFile, realpath, rename, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startJanitorBuildModel } from './helpers/janitor-build-model';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_COLLECTION_DEMO;
const phase = process.env.ORI_COLLECTION_PHASE;
const evidence = 'tasks/evidence-documents-folder-collections';
const music = ['FabFilter', 'Native Instruments', 'Pro Tools', 'Universal Audio'];
const all = [
  ...music,
  'Invoices',
  'Photos',
  'Travel',
  'House',
  'Recipes',
  'Drafts',
  'Drawings'
].sort();
let stop: Awaited<ReturnType<typeof startJanitorBuildModel>> | undefined;
test.afterEach(async () => {
  await stop?.();
});
test.skip(!sandbox, 'requires the isolated folder collection demo');
test('First look and Library share a single decision without a filename grant', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-demo\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(base, 'home');
  expect(await realpath(home)).toBe(home);
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  await installLocalCdn(page);
  const root = join(home, 'Documents');
  const headers = { Origin: baseURL! };
  const card = page.locator('#workspaceDocumentsLook');
  const manager = page.locator('[data-cmd-documents-manager]:visible').first();
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const library = page.getByRole('dialog', { name: 'Documents Library' });
  const lib = (name: string) => library.getByRole('button', { name, exact: true });
  const shot = (name: string) => page.screenshot({ path: `${evidence}/${name}.png` });
  const names = phase === 'conversion' ? ['UAD A', 'UAD B', 'UAD C', 'Spare'] : all;
  if (phase === 'music') {
    expect(process.env.LM_STUDIO_BASE_URL).toBe('http://127.0.0.1:8940/v1');
    const ids = music.map(name => names.indexOf(name) + 1);
    stop = await startJanitorBuildModel({
      nonBuildReply: {
        observation: 'FabFilter and Pro Tools are both names associated with making music.',
        question: 'Do you usually look for these tools together?',
        next: ids.slice(0, 2),
        group: { name: 'Music Production', folders: ids }
      }
    });
  }
  if (phase === 'restart') {
    await page.goto('/workspaces/documents?mode=details');
    const overview = page.locator('[data-interior="documents"]');
    const shortcut = overview.locator('[data-interior-action="collection"]');
    await expect(shortcut).toContainText('Music Production');
    await shortcut.scrollIntoViewIfNeeded();
    await overview.screenshot({ path: `${evidence}/overview.png` });
    const opened = page.waitForResponse(
      r =>
        r.url().endsWith('/documents-first-look') &&
        r.request().postDataJSON().action === 'collection'
    );
    await shortcut.press('Enter');
    const response = await opened;
    const endpoint = response.url();
    const memory = async () => {
      const r = await request.get(endpoint.replace(/documents-first-look$/, 'memory'));
      expect(r.ok()).toBeTruthy();
      return r.text();
    };
    const rows = library.locator('article');
    await expect(rows).toHaveCount(4);
    for (const name of music) await expect(library).toContainText(name);
    await lib('Close').click();
    await overview.getByRole('searchbox').fill('music production');
    await overview.getByRole('searchbox').press('Enter');
    await expect(lib('Music Production')).toBeVisible();
    await shot('search');
    await lib('Music Production').click();
    await expect(rows).toHaveCount(4);
    await lib('Show FabFilter in Files').click();
    const original = page.getByRole('treeitem', { name: 'FabFilter', exact: true });
    await expect(original).toHaveAttribute('aria-selected', 'true');
    await expect(original).toHaveAttribute('aria-expanded', 'false');
    await shot('files');
    await page.getByRole('button', { name: 'Overview', exact: true }).first().click();
    await shortcut.click();
    await expect(rows).toHaveCount(4);
    const before = await memory();
    const correct = async () => {
      await lib('Edit collection').click();
      await library.getByLabel('Pro Tools').uncheck();
      await lib('Save changes').click();
      await expect(rows).toHaveCount(3);
    };
    await correct();
    await lib('Just this collection').click();
    await expect(library).toContainText('Memory is unchanged');
    await shot('just-this');
    await lib('Undo').click();
    await expect(rows).toHaveCount(4);
    expect(await memory()).toEqual(before);
    await library.getByText('Collection history', { exact: true }).click();
    const history = library.locator('.collection-history');
    await expect(history).toContainText('Left separate: Pro Tools');
    await expect(history).toContainText('Undone');
    await history.scrollIntoViewIfNeeded();
    await shot('history');
    await correct();
    await lib('Remember preference').click();
    const wording = library.getByLabel('Preference wording');
    await expect(wording).toHaveValue(/Pro Tools/);
    expect(await memory()).toEqual(before);
    const rule = 'Keep Pro Tools separate from Music Production.';
    await wording.fill(rule);
    await shot('wording');
    await lib('Save preference').click();
    await expect(library).toContainText('Saved in workspace Memory');
    expect(await memory()).toContain(rule);
    await lib('Undo').click();
    await expect(rows).toHaveCount(4);
    await lib('Undo').click();
    await expect(library.getByLabel('Collection name')).toHaveValue('Music Production');
    await expect(library).toContainText(`Your organizing preference: ${rule}`);
    await expect(library).toContainText('Also in this suggestion: Pro Tools');
    await lib('Correct preference').scrollIntoViewIfNeeded();
    await shot('later-suggestion');
    await lib('Correct preference').click();
    await wording.fill('Keep Pro Tools separate until the mix is final.');
    await lib('Save preference').click();
    await expect(library).toContainText('until the mix is final');
    page.once('dialog', d => d.accept());
    await lib('Forget preference').click();
    await expect(library).toContainText('Preference forgotten');
    expect(await memory()).not.toContain('documents-organizing-');
    await shot('forgotten');
    await lib('Save collection').click();
    await expect(rows).toHaveCount(4);
    await lib('Close').click();
    await shortcut.click();
    await expect(rows).toHaveCount(4);
    const old = join(root, 'FabFilter');
    await rename(old, old + '-old');
    await mkdir(old);
    try {
      await lib('Show FabFilter in Files').click();
      await expect(library).toContainText('unavailable');
      await lib('Close').click();
      await shortcut.click();
      await expect(library).toContainText('FabFilter · unavailable');
      await expect(lib('Show FabFilter in Files')).toHaveCount(0);
      await shot('replaced');
    } finally {
      await rmdir(old);
      await rename(old + '-old', old);
    }
    return;
  }
  await freshGuidedHQ(request);
  if (phase === 'music') {
    const model = await request.post('/api/settings/system-model', {
      data: { provider: 'lmstudio', model: 'ori-synthetic-model' }
    });
    expect(model.ok(), await model.text()).toBeTruthy();
  }
  await mkdir(root);
  for (const name of names) await mkdir(join(root, name));
  await writeFile(join(root, 'Loose.txt'), 'Synthetic document', { flag: 'wx' });
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function quick(action: string, fields = {}) {
    const r = await request.post('/api/personal-assistant/everyday-folders', {
      headers,
      data: { hq, action, ...fields }
    });
    expect(r.status(), await r.text()).toBe(200);
    return (await r.json()).folders.find((f: { key: string }) => f.key === 'documents');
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
  const workspace = `/api/workspaces/${row.workspace_id}`;
  await page.goto('/workspaces/documents?mode=map');
  await manager.click();
  await button('Documents first look…').click();
  await Promise.all([page.waitForEvent('load'), button('Start first look').click()]);
  await manager.click();
  await expect(card).toContainText('folders not listed inside');
  if (phase === 'conversion') {
    const draft = await (await request.get(`${workspace}/folder-manager-draft`)).json();
    const kept = await request.post(`${workspace}/documents-first-look`, {
      headers,
      data: {
        revision: draft.first_look.revision,
        action: 'keep',
        name: 'Studio tools',
        folders: names.slice(0, 2)
      }
    });
    expect(kept.status()).toBe(200);
    await page.reload();
    await manager.click();
    await card.getByText('Library, weekly review and access').click();
    await button('Documents Library').click();
    await library.locator('[data-room="shelves"]').click();
    await lib('Review First look').click();
    await expect(library).toContainText('Studio tools');
    await expect(library.locator('article')).toHaveCount(2);
    await shot('legacy');
    await lib('Save collection').click();
    await lib('Edit collection').click();
    await library.getByLabel('Collection name').fill('Studio');
    await expect(library.getByLabel('UAD C')).not.toBeChecked();
    await library.getByText('Add folder', { exact: true }).click();
    await library.getByLabel('Spare').check();
    await lib('Save changes').click();
    await expect(library.locator('article')).toHaveCount(3);
    await shot('edited');
    await lib('Remove collection').click();
    await expect(library).toContainText('Collection removed');
    await shot('removed');
    await lib('Undo').click();
    await expect(library.locator('article')).toHaveCount(3);
    await library.locator('[data-room="shelves"]').click();
    await lib('Studio').click();
    await expect(library.locator('article')).toHaveCount(3);
    await shot('shelf-return');
  } else if (phase === 'music') {
    await expect(card).toContainText('11 folders · 1 loose file');
    await expect(card.getByLabel('Collection name')).toHaveValue('Music Production');
    await expect(card.locator('fieldset input:checked')).toHaveCount(4);
    await expect(button('Open collection')).toHaveCount(0);
    await shot('music-review');
    await button('Save collection').press('Enter');
    await expect(button('Done')).toBeVisible();
    await shot('music-saved');
    await button('Open collection').press('Enter');
    await expect(library.locator('article')).toHaveCount(4);
    for (const name of music) await expect(library).toContainText(name);
    await shot('music-open');
  }
  expect(
    await (
      await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
    ).json()
  ).toEqual([]);
});
