import { expect, type Page } from '@playwright/test';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// file-scanner.spec has checked the demo identity and disposable HOME.
export async function smartCollections(page: Page, home: string, restart = false) {
  const title = 'Tax invoices';
  const name = 'For my accountant';
  const files = page.getByRole('region', { name: 'Files', exact: true });
  const scanner = page.getByRole('dialog', { name: 'Scan files' });
  const collection = page.getByRole('dialog', { name: 'Smart collections' });
  const click = (name: string) => scanner.getByRole('button', { name, exact: true }).click();
  const choose = (name: string) => collection.getByRole('button', { name, exact: true }).click();
  const shot = async (state: string) => {
    expect(await collection.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `tasks/evidence-smart-collections/${state}.png` });
  };
  const trace = () => readFile(join(home, 'scan-reads'), 'utf8');
  const open = async () => {
    await files.getByRole('button', { name: 'Smart collections' }).click();
    await choose(name);
    await expect(collection).toContainText('Last refresh');
  };
  const invoice = (folder: string, item: string) =>
    writeFile(join(home, folder, `${item}.txt`), `Invoice for tax year 2025. ${item} expenses.`, {
      flag: 'wx'
    });
  // The Library has its own separate approval and document IDs. Seed a
  // manual collection before the refresh; reopen it after the restart.
  const manual = async () => {
    await page.goto('/workspaces/documents?mode=map#documents-library');
    const room = page.getByRole('dialog', { name: 'Documents Library' });
    const press = (name: string) => room.getByRole('button', { name, exact: true }).click();
    if (!restart) {
      await room.locator('[data-room=desk]').click();
      await press('Folder access');
      await press('Review Documents filename access');
      await press('Allow filenames');
      await expect(room).toContainText('Filenames only');
      await expect
        .poll(
          async () =>
            (
              await (
                await page.request.get('/api/file-search/sources', {
                  headers: { 'X-Ori-Search': '1' }
                })
              ).json()
            )[0]?.state
        )
        .toBe('ready');
      await room.locator('[data-room=desk]').click();
      await press('Folder access');
      await room.locator('summary').first().click();
      await press('Approve local indexing');
      await expect(room).toContainText('3 of 3 readable');
      await room.locator('[data-room=shelves]').click();
      await press('New collection');
      await room.getByLabel('Collection name').fill('Manual plans');
      await room.getByLabel(/Plan\.txt/).check();
      await press('Save collection');
    }
    await room.getByText('Manual plans', { exact: true }).click();
    await expect(room).toContainText('Plan.txt');
    await expect(room).not.toContainText(name);
    if (restart)
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await room.screenshot({ path: `tasks/evidence-smart-collections/manual-${width}.png` });
      }
    await page.goto('/?view=tree');
  };
  await page.goto('/?view=tree');
  if (restart) {
    const saved = JSON.parse(await readFile(join(home, 'collection-refresh.json'), 'utf8'));
    const endpoint = '/api/heading-out/review';
    const starts: string[] = [];
    page.on('request', req => {
      if (!req.url().endsWith(endpoint)) return;
      const { action } = req.postDataJSON();
      if (action === 'activate' || action === 'scan') starts.push(action);
    });
    const inspect = async (file: string) => {
      const request = page.waitForRequest(
        req => req.url().endsWith(endpoint) && req.postDataJSON().collection?.file
      );
      await collection.locator('.scan-hit').filter({ hasText: file }).click();
      await expect(collection.locator('blockquote').first()).toBeVisible();
      return (await request).postDataJSON();
    };
    const refused = async (data: object) => {
      const response = await page.request.post(endpoint, {
        headers: { Origin: new URL(page.url()).origin },
        data
      });
      expect(response.status()).toBe(409);
      expect(await response.text()).not.toMatch(/Lunch|Books|expenses/);
    };
    await open();
    await expect(collection.locator('time')).toHaveText(saved.when);
    await expect(collection.locator('.scan-hit')).toHaveCount(4);
    await expect(collection.locator('.collection-new')).toHaveCount(1);
    await expect(collection.locator('.scan-hit').filter({ hasText: 'Lunch.txt' })).toContainText(
      'New match'
    );
    await expect(collection).toContainText('Receipt.txt');
    await expect(collection).not.toContainText('Coffee.txt');
    await shot('restart');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await shot('narrow-dark');
    const citation = await inspect('Lunch.txt');
    await expect(collection.locator('blockquote').first()).toContainText('Lunch expenses');
    await shot('restart-passage');
    await rename(join(home, 'Downloads'), join(home, 'Displaced'));
    await mkdir(join(home, 'Downloads'));
    await invoice('Downloads', 'Replacement');
    await expect(collection).toContainText('No current evidence', { timeout: 10000 });
    await expect(collection).not.toContainText('Lunch');
    await refused(citation);
    await shot('revoked-detail');
    await choose('View collections');
    await choose(name);
    await expect(collection.locator('.scan-hit')).toHaveCount(1);
    await expect(collection).toContainText('Books.txt');
    await expect(collection).not.toContainText(/Lunch|Train|Coffee|Receipt|Replacement/);
    await shot('partial-access');
    expect(await trace()).toEqual(saved.trace);
    expect(starts).toEqual([]);
    await choose('Close');
    await files.getByRole('button', { name: 'Scan files' }).click();
    await click(title);
    await scanner.getByRole('checkbox', { name: /^Documents ·/ }).check();
    await scanner.getByLabel('Read contents locally for Documents').check();
    await click('Review scan');
    const pressure = join(home, 'simulate-pressure');
    await writeFile(pressure, 'high', { flag: 'wx' });
    await click('Start scan');
    await click('Stop');
    await expect(scanner).toContainText('Discovery Report');
    await unlink(pressure);
    await click('Close');
    await open();
    await expect(collection).toContainText('Refresh interrupted');
    await expect(collection).toContainText('Not checked this refresh');
    await expect(collection.locator('.collection-new')).toHaveCount(0);
    await shot('interrupted');
    const books = await inspect('Books.txt');
    await choose('Back to matches');
    await expect(collection).toContainText('Books.txt');
    await rename(join(home, 'Documents', 'Books.txt'), join(home, 'original-books.txt'));
    await invoice('Documents', 'Books');
    await expect(collection.locator('.scan-hit')).toHaveCount(0, { timeout: 10000 });
    await refused(books);
    await shot('replaced');
    expect(starts).toEqual(['scan']);
    expect(await trace()).toEqual(saved.trace);
    await expect(readFile(join(home, 'requests.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
    for (const [file, text] of Object.entries({
      'original-books.txt': 'Invoice for tax year 2025. Books expenses.',
      'Documents/Coffee.txt': 'Invoice for tax year 2025. Coffee expenses.',
      'Documents/Plan.txt': 'Project: MAP-113.',
      'Displaced/Train.txt': 'Invoice for tax year 2025. Train expenses.',
      'Displaced/Lunch.txt': 'Invoice for tax year 2025. Lunch expenses.',
      'Displaced/Receipt.txt': 'Reference: BOX-872.'
    }))
      expect(await readFile(join(home, file), 'utf8')).toBe(text);
    await manual();
    return;
  }
  await invoice('Documents', 'Books');
  await invoice('Documents', 'Coffee');
  await invoice('Downloads', 'Train');
  await files.getByRole('button', { name: 'Scan files' }).click();
  await scanner.getByLabel(/What should Ori find/).fill('Find my 2025 tax invoices');
  await scanner.getByLabel('How to check dates').selectOption('tax');
  await scanner.getByLabel('Keywords').fill('');
  for (const folder of ['Documents', 'Downloads'])
    await scanner.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
  await click('Save scan…');
  await scanner.getByLabel('Scan name').fill(title);
  await click('Save scan');
  await click(title);
  await click('New smart collection');
  await collection.getByLabel('Collection name').fill('Before first run');
  await shot('create');
  await choose('Create collection');
  await expect(collection).toContainText('Not run yet');
  await shot('not-run');
  await choose('Close');
  await expect(trace()).rejects.toMatchObject({ code: 'ENOENT' });
  for (const folder of ['Documents', 'Downloads']) {
    await scanner.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    await scanner.getByLabel(`Read contents locally for ${folder}`).check();
  }
  await click('Review scan');
  await click('Start scan');
  await expect(scanner.locator('.scan-hit')).toHaveCount(3, { timeout: 30000 });
  const baseline = await trace();
  await click('Scan again');
  await click(title);
  await click('New smart collection');
  await collection.getByLabel('Collection name').fill(name);
  await choose('Create collection');
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await choose('Close');
  await click('Close');
  await open();
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await shot('baseline');
  await collection.locator('.scan-hit').filter({ hasText: 'Books.txt' }).click();
  await expect(collection.locator('blockquote').first()).toContainText('Books expenses');
  await shot('passage');
  await choose('Back to matches');
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await choose('Other checked files');
  await expect(collection.locator('.scan-hit')).toHaveCount(2);
  await shot('checked');
  await choose('Include Downloads/Receipt.txt');
  await expect(collection.locator('.scan-hit').filter({ hasText: 'Receipt.txt' })).toContainText(
    'Included by you'
  );
  await choose('Exclude Documents/Coffee.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await shot('choices');
  await choose('Other checked files');
  await expect(collection.locator('.scan-hit').filter({ hasText: 'Coffee.txt' })).toContainText(
    'Excluded by you'
  );
  await shot('excluded');
  await choose('Close');
  await open();
  await expect(collection).toContainText('Receipt.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  expect(await trace()).toBe(baseline);
  await choose('Close');
  await manual();
  await invoice('Downloads', 'Lunch');
  const panel = page.locator('#homeHeadingOut');
  await panel.getByRole('switch', { name: 'Away Mode' }).click();
  await panel
    .getByRole('combobox', { name: 'Include a saved scan' })
    .selectOption({ label: title });
  for (const folder of ['Documents', 'Downloads']) {
    await panel.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    await panel.getByLabel(`Read contents locally for ${folder}`).check();
  }
  await panel.getByRole('button', { name: 'Activate Away Mode' }).click();
  await panel.getByRole('button', { name: 'Confirm this review' }).click();
  await expect(panel.getByRole('button', { name: 'Open private scan comparison' })).toBeVisible({
    timeout: 30000
  });
  await panel.getByRole('button', { name: 'Close departure check' }).click();
  await open();
  await expect(collection.locator('.collection-new')).toHaveCount(1);
  await expect(collection.locator('.scan-hit').filter({ hasText: 'Lunch.txt' })).toContainText(
    'New match'
  );
  await expect(collection).toContainText('Receipt.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  await shot('away-refresh');
  await writeFile(
    join(home, 'collection-refresh.json'),
    JSON.stringify({ trace: await trace(), when: await collection.locator('time').innerText() }),
    { flag: 'wx' }
  );
}
