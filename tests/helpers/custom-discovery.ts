import { expect, type Page } from '@playwright/test';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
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
    // Focus changes while a paid request is outstanding must not discard
    // the response or trigger a second send. Hold only the response.
    await page.route('**/api/heading-out/review', async route => {
      if (route.request().postDataJSON().action !== 'scan-send') return route.continue();
      const response = await route.fetch();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await route.fulfill({ response });
    });
    await click('Approve and send once');
    await expect(scan).toContainText('AI suggestion · not evidence');
    const recheck = page.waitForResponse(
      res =>
        res.url().endsWith('/api/heading-out/review') &&
        res.request().postDataJSON()?.action === 'scan-inspect'
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await recheck;
    await expect(scan).toContainText('Research');
    expect(await readFile(join(home, 'requests.jsonl'), 'utf8')).toBe(exact + '\n');
    await shot('suggestion-phone-dark');
    await click('Back to matches');
    const history = scan.getByRole('combobox', { name: /Scan history/ });
    const first = await history.inputValue();
    await click('Open Reference Explorer');
    const explorer = page.getByRole('dialog', { name: 'Reference Explorer' });
    await explorer.getByRole('button', { name: 'Scan files' }).press('Enter');
    const ask = scan.getByLabel(/What should Ori find/);
    await expect(ask).toHaveValue('');
    await ask.fill('Find invoices related to my 2025 taxes.');
    await scan.getByLabel('How to check dates').selectOption('tax');
    const docs = scan.getByRole('checkbox', { name: /^Documents ·/ });
    await docs.check();
    const read = scan.getByLabel('Read contents locally for Documents');
    await expect(read).not.toBeChecked();
    await shot('explorer-question');
    await click('Review scan');
    await click('Start scan');
    await expect(scan.locator('.scan-hit')).toHaveCount(1, { timeout: 30000 });
    await click('Keep metadata only');
    await expect(scan).toContainText('contents not examined');
    await expect(scan).not.toContainText(/Paper.txt|Deductible|Research/);
    await expect(scan.locator('blockquote')).toHaveCount(0);
    await shot('metadata-only');
    await history.selectOption(first);
    await expect(scan).toContainText('Review depth changed');
    await expect(scan).not.toContainText(/Paper.txt|Deductible/);
    await shot('restricted-history');
    await absent('unexpected-read');
    await unlink(join(home, 'inspection-only'));

    // The same bytes, a different question, and a deterministic pause before inventory.
    await page.setViewportSize({ width: 1280, height: 820 });
    await put('simulate-pressure', 'high');
    await click('Scan again');
    await ask.fill('Find AC-412');
    await scan.getByLabel('Identifiers').fill('AC-413');
    await docs.check();
    await read.check();
    await click('Review scan');
    await click('Start scan');
    await expect(scan).toContainText('Mac memory pressure is high');
    await click('Pause');
    await expect(scan).toContainText('Scan paused');
    await shot('paused');
    await unlink(join(home, 'simulate-pressure'));
    await click('Resume');
    await expect(scan.locator('.scan-hit')).toHaveCount(1, { timeout: 30000 });
    await expect(scan).toContainText('ID: AC-413');
    await expect(scan).not.toContainText('AC-412');
    await put('inspection-only', 'guard');
    await scan.locator('.scan-hit').click();
    await expect(scan.locator('blockquote')).toContainText('AC-413');
    await shot('different-question');
    await click('Back to matches');
    await expect(scan.locator('.scan-hit')).toHaveCount(1);
    await rename(join(home, 'Documents/Paper.txt'), join(home, 'Original.txt'));
    await put('Documents/Paper.txt', 'AC-413 is a replacement');
    await scan.locator('.scan-hit').click();
    await expect(scan).toContainText('No current evidence');
    await expect(scan.locator('blockquote')).toHaveCount(0);
    await shot('replacement-refused');
    await click('Back to matches');
    await expect(scan).toContainText('Some evidence is no longer available');
    await expect(scan.locator('.scan-hit')).toHaveCount(0);
    await put('simulate-pressure', 'high');
    await click('Scan again');
    await ask.fill('Find receipts');
    await docs.check();
    await click('Review scan');
    await click('Start scan');
    await click('Stop');
    await expect(scan).toContainText('Incomplete coverage');
    await expect(scan).toContainText('Not yet listed');
    await expect(scan).toContainText('No files were checked for this question');
    await expect(scan).toContainText('Type: receipt');
    await shot('interrupted');
    expect(await readFile(join(home, 'requests.jsonl'), 'utf8')).toBe(exact + '\n');
    expect(await readFile(join(home, 'Original.txt'), 'utf8')).toContain(
      'Deductible for tax year 2025'
    );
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
