import { expect, test } from '@playwright/test';
import { mkdir, readFile, readdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

const sandbox = process.env.ORI_DOCUMENTS_LOOK_SANDBOX;
test.skip(!sandbox, 'requires a fresh split-profile wt demo');
test('Arthur reviews Documents without indexing or moving originals', async ({
  page,
  request,
  baseURL
}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(10000);
  expect(baseURL).toMatch(/^http:\/\/localhost:\d+$/);
  const base = await realpath(sandbox!);
  expect(base).toMatch(/\/ori-(demo|e2e)\.[^/]+$/);
  expect((await readFile(join(base, '.ori-demo-owner'), 'utf8')).trim()).toBe(
    `worktree=${await realpath('.')}`
  );
  const home = join(base, 'home');
  expect((await (await request.get('/api/settings/system-paths')).json()).home_dir).toBe(home);
  expect(await realpath(home)).toBe(home);
  await freshGuidedHQ(request);
  const root = join(home, 'Documents');
  await mkdir(root);
  const names = ['UAD Amps', 'UAD Bass', 'UAD Keys', 'UAD Synths', 'UAD Notes'];
  for (const name of [...names, 'Invoices']) await mkdir(join(root, name));
  await writeFile(join(root, 'UAD Notes', 'Sessions.txt'), 'private', { flag: 'wx' });
  const invoice = 'Invoice-123.txt';
  await writeFile(join(root, invoice), 'Synthetic invoice due 2028-03-21', { flag: 'wx' });
  const old = new Date(Date.now() - 86400000);
  await utimes(join(root, invoice), old, old);
  const original = (await readdir(root)).sort();
  const hq = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
  async function quick(action: string, fields = {}) {
    const r = await request.post('/api/personal-assistant/everyday-folders', {
      headers: { Origin: baseURL! },
      data: { hq, action, ...fields }
    });
    expect(r.status(), await r.text()).toBe(200);
    return (await r.json()).folders.find((f: any) => f.key === 'documents');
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
  expect(row.manager, JSON.stringify(row)).toBe('Arthur');
  await installLocalCdn(page);
  const calls: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (path.endsWith('/folder-manager-look') || path.endsWith('/documents-first-look'))
      calls.push(path.split('/').pop()!);
  });
  const manager = page.locator('[data-cmd-documents-manager]:visible').first();
  const card = page.locator('#workspaceDocumentsLook');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  const shot = (name: string) =>
    page.screenshot({ path: `tasks/evidence-documents-intelligent-first-look/${name}.png` });
  await page.goto('/workspaces/documents?mode=map');
  await manager.click({ timeout: 10000 });
  await button('Documents first look…').click();
  await expect(card).toContainText('No indexing or moves');
  await shot('disclosure');
  await button('Not now').click();
  await page.reload();
  await manager.click();
  expect(calls).toEqual([]);
  await button('Documents first look…').click();
  await Promise.all([page.waitForEvent('load'), button('Start first look').click()]);
  await manager.click();
  await expect(card).toContainText('5 folders start with');
  await expect(card).toContainText('6 folders not listed inside');
  await shot('observation');
  await card.getByText('Choose folders to list next').click();
  await card.locator('details').getByLabel('UAD Notes').check();
  await button('List selected folders').click();
  await expect(card).toContainText('5 folders not listed inside');
  await card.getByText('Choose folders to list next').click();
  await expect(card).toContainText('Sessions.txt');
  await shot('one-folder');
  expect(calls).toEqual(['folder-manager-look', 'documents-first-look']);
  await button('Review group').click();
  await card.locator('fieldset').getByLabel('UAD Notes').uncheck();
  await card.getByLabel('Group name').fill('Studio tools');
  await shot('exceptions');
  await button('Keep group').click();
  await expect(card).toContainText('Studio tools · 4 folders');
  await page.reload();
  await manager.click();
  await expect(card).toContainText('Studio tools · 4 folders');
  await expect(card).toContainText('Separate: Invoices · UAD Notes');
  await shot('kept');
  expect((await readdir(root)).sort()).toEqual(original);
  await button('Undo group').click();
  await expect(button('Review group')).toBeVisible();
  await button('Dismiss suggestion').click();
  await expect(card).toContainText('left the folders separate');
  await page.reload();
  await manager.click();
  await expect(button('Review group')).toHaveCount(0);
  await shot('dismissed');
  expect((await readdir(root)).sort()).toEqual(original);
  const find = card.locator('summary').filter({ hasText: 'Find by name' });
  await find.click();
  await card.getByRole('searchbox').fill('Invoice');
  await expect(card.locator('article')).toHaveCount(1);
  await button('Save favorite').click();
  await expect(card).toContainText('Favorite saved');
  await page.reload();
  await manager.click();
  await find.click();
  await expect(card.getByRole('article').first()).toContainText('Remove favorite');
  await button('Review one-time read').click();
  await expect(button('Read once')).toBeVisible();
  await shot('read-consent');
  await button('Cancel read').click();
  await expect(card.locator('blockquote')).toHaveCount(0);
  await button('Review one-time read').click();
  await button('Read once').click();
  await expect(card.locator('blockquote')).toContainText('Synthetic invoice due 2028-03-21');
  await shot('excerpt');
  await button('Clear excerpt').click();
  await find.click();
  await button('Weekly review').click();
  const library = page.getByRole('dialog', { name: 'Documents Library' });
  const libButton = (name: string) => library.getByRole('button', { name, exact: true });
  await expect(library).toContainText('No indexed folders');
  await expect(library).toContainText(invoice);
  await expect(library).not.toContainText('Synthetic invoice due');
  await shot('weekly-off');
  await libButton('Close').click();
  await manager.click();
  const interview = button('Tell me how you organize');
  await interview.click();
  const answer = card.locator('textarea');
  await answer.fill('Leave open invoices loose.');
  await button('Review wording').click();
  await shot('preference');
  await button('Save').click();
  await expect(card).toContainText('Saved in workspace Memory');
  await button('Close').click();
  await manager.click();
  await interview.click();
  await expect(card).toContainText('You told me: Leave open invoices loose.');
  await button('Edit current preference').click();
  await answer.fill('Leave invoices loose until paid.');
  await button('Save').click();
  await expect(card).toContainText('Saved in workspace Memory');
  await button('Close').click();
  await manager.click();
  await interview.click();
  await expect(card).toContainText('You told me: Leave invoices loose until paid.');
  page.once('dialog', dialog => dialog.accept());
  await button('Forget preference').click();
  await expect(card).toContainText('Preference removed');
  await button('Close').click();
  expect((await readdir(root)).sort()).toEqual(original);
  await manager.click();
  await button('Build a Filing station').click();
  const station = page.getByRole('dialog', { name: 'Filing', exact: true });
  const build = station.getByRole('button', { name: 'Build the station', exact: true });
  await expect(build).toBeVisible();
  await shot('access');
  const prepared = page.waitForResponse(
    r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/prepare-review'),
    { timeout: 15000 }
  );
  await build.click();
  const r = await prepared;
  expect(r.status(), await r.text()).toBe(200);
  const building = page.locator('[data-cmd-hq-station="file-janitor"]:visible');
  await expect(building).toContainText('1 to review', { timeout: 15000 });
  await building.click();
  await station
    .getByRole('button', { name: 'Into my folders', exact: true })
    .click({ timeout: 10000 });
  const shelves = station.locator('.fj-shelves');
  const place = async () => {
    await shelves.getByRole('button', { name: invoice, exact: true }).click({ timeout: 6000 });
    await shelves
      .getByRole('button', { name: 'Move here: Invoices', exact: true })
      .click({ timeout: 6000 });
  };
  await expect(shelves).toContainText(invoice);
  if (await shelves.getByText('0 ready to file', { exact: false }).count()) await place();
  await shelves.getByText('Preview filing paths').click();
  await expect(shelves).toContainText(`Documents/${invoice} → Documents/Invoices/${invoice}`);
  await shot('preview');
  await shelves.getByRole('button', { name: 'Cancel preview' }).click();
  await expect(shelves).toContainText('Preview canceled');
  expect((await readdir(root)).sort()).toEqual(original);
  await place();
  await shelves.getByText('Preview filing paths').click();
  await shelves.getByRole('button', { name: 'File 1 file', exact: true }).click();
  const undo = station.getByRole('button', { name: 'Undo all', exact: true });
  await expect(undo).toBeVisible({ timeout: 10000 });
  expect(await readdir(join(root, 'Invoices'))).toEqual([invoice]);
  await shot('receipt');
  await undo.click();
  await expect.poll(async () => (await readdir(root)).sort()).toEqual(original);
  expect(await readFile(join(root, invoice), 'utf8')).toBe('Synthetic invoice due 2028-03-21');
  await expect(station.locator('#fileJanitorUndone')).toBeVisible();
  await shot('put-back');
  await station.getByRole('button', { name: 'Back to map', exact: true }).click();
  await expect(station).toBeHidden();
  await page.reload();
  await manager.click({ timeout: 10000 });
  await expect(card).toContainText('left the folders separate');
  await button('Folder access').click();
  await libButton('Review Documents filename access').click();
  await libButton('Allow filenames').click();
  await expect(library).toContainText('Filenames only');
  await expect
    .poll(
      async () =>
        (
          await (
            await request.get('/api/file-search/sources', { headers: { 'X-Ori-Search': '1' } })
          ).json()
        )[0]?.state
    )
    .toBe('ready');
  await libButton('Close').click();
  await manager.click();
  await find.click();
  await card.getByRole('article').first().getByRole('button', { name: 'Find in Library' }).click();
  await expect(library).toContainText('Only filenames were searched.');
  await expect(library.locator('article')).toContainText(invoice);
  await libButton('Folder access').click();
  await library.locator('summary').first().click();
  await libButton('Approve local indexing').click();
  await expect(library).toContainText('2 of 2 readable', { timeout: 15000 });
  await libButton('Close').click();
  await manager.click();
  await button('Weekly review').click();
  await libButton('Review date').click();
  await expect(library).toContainText('Synthetic invoice due 2028-03-21');
  await expect(library).toContainText(invoice);
  await shot('date-source');
  await libButton('Not now').click();
  await libButton('Review date').click();
  await libButton('Confirm HQ ticket').click();
  await expect(library).toContainText('Saved in Personal HQ');
  await shot('follow-up');
});
