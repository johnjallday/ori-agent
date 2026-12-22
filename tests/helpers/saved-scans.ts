import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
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
    return;
  }
  await expect(page.getByRole('switch', { name: 'Away Mode' })).not.toBeChecked();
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
