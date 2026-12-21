import { expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Called only after file-scanner.spec verifies the disposable profile and owner.
export async function customDiscovery(page: Page, home: string, restart: boolean) {
  const scan = page.getByRole('dialog', { name: 'Scan files' });
  const open = page
    .getByRole('region', { name: 'Files', exact: true })
    .getByRole('button', { name: 'Scan files' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const shot = async (name: string) => {
    expect(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `tasks/evidence-custom-discovery/${name}.png` });
  };
  const put = (name: string, data: string) => writeFile(join(home, name), data, { flag: 'wx' });
  const absent = (name: string) =>
    expect(readFile(join(home, name))).rejects.toMatchObject({ code: 'ENOENT' });
  const starts: object[] = [];
  page.on('request', req => {
    if (req.url().endsWith('/api/heading-out/review') && req.postDataJSON()?.action === 'scan')
      starts.push(req.postDataJSON());
  });
  await page.goto('/?view=tree');
  if (restart) {
    await open.click();
    await click('Discovery Report');
    await expect(scan).toContainText('1 unreadable');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
    await scan.locator('.scan-hit').filter({ hasText: 'Paper.txt' }).click();
    await expect(scan.locator('blockquote').last()).toContainText('Deductible for tax year 2025');
    await shot('citation-phone-dark');
    await click('Preview AI help');
    await expect(scan).toContainText('Recording test provider');
    const exact = await scan.locator('pre').innerText();
    expect(JSON.parse(exact)).toEqual({
      criteria: {
        types: ['invoice'],
        identifiers: [],
        keywords: ['tax'],
        dates: ['2025'],
        date_mode: 'tax'
      },
      match_basis: 'text'
    });
    await shot('preview-phone-dark');
    await absent('requests.jsonl');
    await click('Approve and send once');
    await expect(scan).toContainText('AI suggestion · not evidence');
    await expect(scan).toContainText('Research');
    expect(await readFile(join(home, 'requests.jsonl'), 'utf8')).toBe(exact + '\n');
    await shot('suggestion-phone-dark');
  } else {
    await put(
      'Documents/Paper.txt',
      'Invoice for travel. ' + 'line item '.repeat(150) + 'Deductible for tax year 2025. AC-413.'
    );
    await put('Documents/2025-tax-invoice.txt', 'Shopping list');
    await put('Documents/Locked.pdf', 'Unreadable');
    const choose = async () => {
      await open.click();
      await scan.getByLabel(/What should Ori find/).fill('Find invoices related to my 2025 taxes.');
      await expect(scan.getByLabel('Document types')).toHaveValue('invoice');
      await expect(scan.getByLabel('Keywords')).toHaveValue('tax');
      await scan.getByLabel('How to check dates').selectOption('tax');
      await scan.getByRole('checkbox', { name: /^Documents ·/ }).check();
      await scan.getByLabel('Read contents locally for Documents').check();
      await scan.getByRole('checkbox', { name: /^Downloads ·/ }).check();
      await click('Review scan');
    };
    await choose();
    await shot('confirm');
    await scan.evaluate(el => (el.scrollTop = 0));
    await shot('refine');
    await click('Cancel');
    expect(starts).toHaveLength(0);
    await choose();
    await click('Start scan');
    await expect(scan).toContainText('1 unreadable', { timeout: 30000 });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      criteria: { types: ['invoice'], dates: ['2025'], date_mode: 'tax', keywords: ['tax'] },
      selected: [
        { key: 'documents', contents: true },
        { key: 'downloads', contents: false }
      ]
    });
    await put('inspection-only', 'guard');
    await expect(scan.locator('.scan-hit')).toHaveCount(2);
    await expect(scan).not.toContainText('Deductible');
    await shot('matches');
    await scan.locator('.scan-hit').filter({ hasText: '2025-tax-invoice.txt' }).press('Enter');
    await expect(scan).toContainText('Possible match · Filename only');
    await expect(scan.locator('blockquote')).toHaveCount(0);
    await shot('name-only');
    await click('Back to matches');
    await scan.locator('.scan-hit').filter({ hasText: 'Paper.txt' }).press('Enter');
    await expect(scan).toContainText('Supported by text');
    await expect(scan).toContainText('Passage 2');
    await expect(scan.locator('blockquote').last()).toContainText('Deductible for tax year 2025');
    await shot('citation');
    await click('Preview AI help');
    await expect(scan).toContainText('Recording test provider');
    await expect(scan).not.toContainText(/Paper.txt|Deductible|AC-413/);
    await shot('preview');
    await click('Keep local');
    await expect(scan).toContainText('Kept local. Nothing sent.');
    await expect(scan.locator('blockquote')).toHaveCount(2);
    await shot('declined');
    await absent('requests.jsonl');
  }
  await absent('unexpected-read');
}
