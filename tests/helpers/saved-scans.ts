import { expect, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// file-scanner.spec verifies the isolated demo owner and HOME first.
export async function savedScans(page: Page, home: string, restart: boolean) {
  const title = '2025 Tax Documents';
  const scan = page.getByRole('dialog', { name: 'Scan files' });
  const open = page
    .getByRole('region', { name: 'Files', exact: true })
    .getByRole('button', { name: 'Scan files' });
  const click = (name: string) => scan.getByRole('button', { name, exact: true }).click();
  const shot = async (name: string) => {
    expect(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: `tasks/evidence-saved-file-scans/${name}.png` });
  };
  const checkRead = async (folder: string) => {
    await scan.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    const read = scan.getByLabel(`Read contents locally for ${folder}`);
    await expect(read).not.toBeChecked();
    await read.check();
  };
  const invoice = async (folder: string, name: string) =>
    writeFile(join(home, folder, `${name}.txt`), `Invoice for tax year 2025. ${name} expenses.`, {
      flag: 'wx'
    });
  await page.goto('/?view=tree');
  await open.click();
  if (!restart) {
    await scan.getByLabel(/What should Ori find/).fill('Find my 2025 tax invoices');
    await scan.getByLabel('How to check dates').selectOption('tax');
    await scan.getByLabel('Keywords').fill('');
    for (const folder of ['Documents', 'Downloads'])
      await scan.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    await click('Save scan…');
    await scan.getByLabel('Scan name').fill(title);
    await shot('save');
    await click('Save scan');
    await click(title);
    await expect(scan).toContainText('Tax year label: 2025');
    await expect(scan).not.toContainText('Keywords:');
    await shot('definition');
    await expect(readFile(join(home, 'scan-reads'))).rejects.toMatchObject({ code: 'ENOENT' });
    await invoice('Downloads', 'Train');
    await invoice('Documents', 'Books');
    for (const folder of ['Documents', 'Downloads']) await checkRead(folder);
    await click('Review scan');
    await shot('manual-confirm');
    await click('Start scan');
    await expect(scan.locator('.scan-hit')).toHaveCount(2, { timeout: 30000 });
    await expect(scan).toContainText('First run');
    await shot('baseline');
    for (const name of ['Books', 'Train']) {
      await scan
        .locator('.scan-hit')
        .filter({ hasText: `${name}.txt` })
        .click();
      await expect(scan.locator('blockquote').first()).toContainText(`${name} expenses`);
      await shot(`baseline-${name}`);
      await click('Back to matches');
    }
    return;
  }
  await expect(page.getByRole('switch', { name: 'Away Mode' })).not.toBeChecked();
  await click(title);
  await expect(scan).toContainText('Tax year label: 2025');
  await click('Close');
  await invoice('Downloads', 'Lunch');
  const panel = page.locator('#homeHeadingOut');
  const toggle = panel.getByRole('switch', { name: 'Away Mode' });
  await toggle.click();
  const saved = panel.getByRole('combobox', { name: 'Include a saved scan' });
  await expect(saved).toHaveValue('');
  await saved.selectOption({ label: title });
  const activate = panel.getByRole('button', { name: 'Activate Away Mode' });
  await expect(activate).toBeDisabled();
  await expect(panel).toContainText('No folders in common');
  for (const folder of ['Documents', 'Downloads']) {
    await panel.getByRole('checkbox', { name: new RegExp(`^${folder} ·`) }).check();
    const read = panel.getByLabel(`Read contents locally for ${folder}`);
    await expect(read).not.toBeChecked();
    await read.check();
    if (folder === 'Documents') {
      await expect(panel).toContainText('Downloads · Skipped');
      await saved.scrollIntoViewIfNeeded();
      await page.screenshot({ path: 'tasks/evidence-saved-file-scans/away-scope.png' });
    }
  }
  await activate.click();
  await expect(panel).toContainText('Find my 2025 tax invoices');
  await expect(panel).toContainText('Tax year label: 2025');
  await expect(panel.getByLabel('AI category suggestions for this review')).not.toBeChecked();
  await page.screenshot({ path: 'tasks/evidence-saved-file-scans/away-confirm.png' });
  await panel.getByRole('button', { name: 'Confirm this review' }).click();
  const comparison = panel.getByRole('button', { name: 'Open private scan comparison' });
  await expect(comparison).toBeVisible({ timeout: 30000 });
  await page.screenshot({ path: 'tasks/evidence-saved-file-scans/away-report.png' });
  await comparison.click();
  await expect(scan.locator('.scan-hit')).toHaveCount(3, { timeout: 30000 });
  await expect(scan.locator('.scan-hit').filter({ hasText: 'Lunch.txt' })).toContainText(
    'New match'
  );
  await expect(scan.locator('.scan-hit').filter({ hasText: 'Unchanged match' })).toHaveCount(2);
  await shot('away-comparison');
  await scan.locator('.scan-hit').filter({ hasText: 'Lunch.txt' }).click();
  await expect(scan.locator('blockquote').first()).toContainText('Lunch expenses');
  await shot('away-citation');
  await click('Back to matches');
  await expect(scan.getByRole('combobox', { name: /Scan history/ }).locator('option')).toHaveCount(
    2
  );
  await expect(readFile(join(home, 'requests.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
  await click('Scan again');
  await click(title);
  await click('Edit');
  await expect(scan.getByLabel('Keywords')).toHaveValue('');
  await expect(scan.getByLabel('How to check dates')).toHaveValue('tax');
  await scan.getByLabel('Scan name').fill('Tax papers');
  await shot('edit-restart');
  await click('Save scan');
  await click('Tax papers');
  await click('Delete…');
  await shot('delete');
  await click('Delete scan');
  await expect(scan.getByRole('button', { name: 'Review scan' })).toBeDisabled();
  await expect(scan).not.toContainText('Tax papers');
}
