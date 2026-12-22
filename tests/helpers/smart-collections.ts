import { expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// file-scanner.spec has checked the demo identity and disposable HOME.
export async function smartCollections(page: Page, home: string) {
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
  const invoice = (folder: string, item: string) => writeFile(join(home, folder, `${item}.txt`), `Invoice for tax year 2025. ${item} expenses.`, {flag:'wx'});
  await page.goto('/?view=tree');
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
  await collection.getByLabel('Collection name').fill(name);
  await shot('create');
  await choose('Create collection');
  await expect(collection).toContainText('Not run yet');
  await shot('not-run');
  await choose('Close');
  await expect(trace()).rejects.toMatchObject({code:'ENOENT'});
  for (const folder of ['Documents', 'Downloads']) {
    await scanner.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    await scanner.getByLabel(`Read contents locally for ${folder}`).check();
  }
  await click('Review scan');
  await click('Start scan');
  await expect(scanner.locator('.scan-hit')).toHaveCount(3, {timeout:30000});
  await click('Close');
  const baseline = await trace();
  await open();
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await shot('baseline');
  await collection.locator('.scan-hit').filter({hasText:'Books.txt'}).click();
  await expect(collection.locator('blockquote').first()).toContainText('Books expenses');
  await shot('passage');
  await choose('Back to matches');
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await choose('Other checked files');
  await expect(collection.locator('.scan-hit')).toHaveCount(2);
  await shot('checked');
  await choose('Include Receipt.txt');
  await expect(collection.locator('.scan-hit').filter({hasText:'Receipt.txt'})).toContainText('Included by you');
  await choose('Exclude Coffee.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  await expect(collection.locator('.scan-hit')).toHaveCount(3);
  await shot('choices');
  await choose('Other checked files');
  await expect(collection.locator('.scan-hit').filter({hasText:'Coffee.txt'})).toContainText('Excluded by you');
  await shot('excluded');
  await choose('Close');
  await open();
  await expect(collection).toContainText('Receipt.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  expect(await trace()).toBe(baseline);
  await choose('Close');
  await invoice('Downloads', 'Lunch');
  const panel = page.locator('#homeHeadingOut');
  await panel.getByRole('switch', {name:'Away Mode'}).click();
  await panel.getByRole('combobox', {name:'Include a saved scan'}).selectOption({label:title});
  for (const folder of ['Documents','Downloads']) {
    await panel.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    await panel.getByLabel(`Read contents locally for ${folder}`).check();
  }
  await panel.getByRole('button',{name:'Activate Away Mode'}).click();
  await panel.getByRole('button',{name:'Confirm this review'}).click();
  await expect(panel.getByRole('button',{name:'Open private scan comparison'})).toBeVisible({timeout:30000});
  await panel.getByRole('button', { name: 'Close departure check' }).click();
  await open();
  await expect(collection.locator('.collection-new')).toHaveCount(1);
  await expect(collection.locator('.scan-hit').filter({hasText:'Lunch.txt'})).toContainText('New match');
  await expect(collection).toContainText('Receipt.txt');
  await expect(collection).not.toContainText('Coffee.txt');
  await shot('away-refresh');
  await writeFile(join(home,'collection-refresh.json'),JSON.stringify({trace:await trace(),when:await collection.locator('time').innerText()}),{flag:'wx'});
}
