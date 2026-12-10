import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { downloadsReportDesk } from './helpers/downloads-report-desk';

const sandbox = process.env.ORI_SANDBOX;
const model = process.env.ORI_REPORT_MODEL;
const evidence = 'tasks/evidence-downloads-next-action';
test.skip(
  !sandbox || process.platform !== 'darwin' || !model,
  'requires an isolated Mac and Claude API lead'
);

test('the Downloads band opens the Files review without answering the report', async ({ page }) => {
  test.setTimeout(180000);
  let requests = 0;
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/suggest-folders')) requests++;
  });
  const { state, directory } = await downloadsReportDesk(page, sandbox!, model!);
  const band = page.getByRole('region', { name: 'Next action', exact: true });
  const button = band.getByRole('button', { name: 'Suggest folders…' });
  const list = band.getByRole('menu', { name: 'Suggest folders in' });
  const tab = (mode: string) => page.locator(`[data-cmd-view-mode="${mode}"]`).first();
  const building = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]`).first();
  await expect(building).toContainText('11 loose files');
  await building.screenshot({ path: join(evidence, 'building.png') });
  await tab('files').click();
  const row = page.getByRole('treeitem', { name: /^Downloads Linked folder/ }).first();
  await expect(row).toContainText('11 loose files');
  await row.screenshot({ path: join(evidence, 'files-row.png') });
  await tab('map').click();
  for (const mode of ['map', 'details']) {
    if (mode !== 'map') await tab(mode).click();
    await expect(band).toContainText('11 loose files in Downloads');
    await expect(band).toContainText('and 8 more');
    await expect(band.getByRole('button', { name: 'Read the report' })).toBeVisible();
    await button.press('Enter');
    const docs = list.getByRole('menuitem', { name: /^Documents/ });
    await expect(docs).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(docs).toBeFocused();
    await page.evaluate(() => (window as any).workspaceCommand.render());
    await expect(docs).toBeFocused();
    await band.screenshot({ path: join(evidence, `${mode}-places.png`) });
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  }
  await button.press('Enter');
  await list.getByRole('menuitem', { name: /Choose a folder/ }).press('Enter');
  await page
    .getByRole('dialog', { name: 'Choose a folder', exact: true })
    .getByRole('button', { name: 'Cancel' })
    .press('Enter');
  expect(requests).toBe(0);
  await button.press('Enter');
  await list.getByRole('menuitem', { name: /^Documents/ }).press('Enter');
  const files = page.locator('#workspace-files-view');
  const panel = files.getByRole('region', { name: 'Split view', exact: true });
  await expect(panel).toContainText('11 selected');
  await expect(panel.locator('[data-guide]')).toContainText('suggested these folders', {
    timeout: 70000
  });
  expect(requests).toBe(1);
  expect(await state()).toBe('reported');
  await panel.screenshot({ path: join(evidence, 'review.png') });
});
