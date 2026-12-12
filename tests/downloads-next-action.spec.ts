import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { downloadsReportDesk } from './helpers/downloads-report-desk';

const sandbox = process.env.ORI_SANDBOX;
const model = process.env.ORI_REPORT_MODEL;
const evidence = 'tasks/evidence-downloads-next-action';
test.skip(
  !sandbox || process.platform !== 'darwin' || !model,
  'requires an isolated Mac and Claude API lead'
);

test('the Downloads station opens file choices, including after a report is closed', async ({
  page
}) => {
  test.setTimeout(180000);
  let suggestions = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/suggest-folders')) suggestions++;
  });
  const { state, directory, src, names } = await downloadsReportDesk(page, sandbox!, model!);
  const card = page.getByRole('region', { name: 'Next action', exact: true });
  const tab = (mode: string) => page.locator(`[data-cmd-view-mode="${mode}"]`).first();
  const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]`).first();
  const report = page.locator('dialog.linked-look-report');
  const files = page.locator('#workspace-files-view');
  const row = files.getByRole('treeitem', { name: /^Downloads Linked folder/ }).first();
  await expect(station).toContainText('11 loose files');
  await expect(card).toHaveCount(0);
  await station.screenshot({ path: join(evidence, 'building.png') });
  await tab('details').click();
  await expect(tab('details')).toHaveAttribute('aria-pressed', 'true');
  await expect(card).toHaveCount(0);
  await tab('files').click();
  await expect(row).toContainText('11 loose files');
  await row.screenshot({ path: join(evidence, 'files-row.png') });
  await tab('map').click();
  await station.press('Enter');
  await page
    .getByRole('dialog', { name: 'Downloads mailroom' })
    .getByRole('button', { name: 'View report' })
    .press('Enter');
  await expect(report).toContainText('Acme contract.pdf');
  await expect(report).toContainText('and 5 more');
  await report.screenshot({ path: join(evidence, 'station-choices.png') });
  await report.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  await expect.poll(state).toBe('kept');
  await expect(station).toContainText('11 loose files');
  await station.press('Enter');
  await page
    .getByRole('dialog', { name: 'Downloads mailroom' })
    .getByRole('button', { name: 'View report' })
    .press('Enter');
  await report.getByRole('button', { name: 'Choose a folder…' }).press('Enter');
  await page
    .getByRole('dialog', { name: 'Choose a folder', exact: true })
    .getByRole('button', { name: 'Cancel' })
    .press('Enter');
  expect(suggestions).toBe(0);
  expect(names.every(name => existsSync(join(src, name)))).toBe(true);
  await report.getByRole('button', { name: 'Documents', exact: true }).press('Enter');
  const panel = files.getByRole('region', { name: 'Split view', exact: true });
  await expect(panel).toContainText('11 selected');
  await expect(panel.locator('[data-guide]')).toContainText('suggested these folders', {
    timeout: 70000
  });
  expect(suggestions).toBe(1);
  expect(names.every(name => existsSync(join(src, name)))).toBe(true);
  await panel.screenshot({ path: join(evidence, 'review.png') });
  for (const [name, label] of [
    [names[0], 'Documents › Contracts'],
    [names[1], 'Leave in Downloads']
  ]) {
    await panel.getByRole('button', { name, exact: true }).press('Enter');
    await panel
      .getByRole('combobox', { name: `Destination for ${name}`, exact: true })
      .selectOption({ label });
  }
  const move = panel.locator('[data-apply]');
  await expect(move).toBeEnabled();
  const moved = Number((await move.innerText()).match(/\d+/)?.[0]);
  await move.press('Enter');
  await expect(files.locator('.wf-undo-line')).toContainText(`Moved ${moved} item`);
  await tab('map').click();
  await expect(station).not.toContainText('loose files');
  await station.press('Enter');
  await page
    .getByRole('dialog', { name: 'Downloads mailroom' })
    .getByRole('button', { name: 'All files' })
    .press('Enter');
  await expect(files).toBeVisible();
  await expect(report).toHaveCount(0);
  await tab('map').click();
  const arrivals = ['Arrival A.txt', 'Arrival B.txt', 'Arrival C.txt'];
  for (const name of arrivals) writeFileSync(join(src, name), 'new');
  await page.reload();
  await expect(station).toContainText('3 new files');
  await station.press('Enter');
  await page
    .getByRole('dialog', { name: 'Downloads mailroom' })
    .getByRole('button', { name: 'View report' })
    .press('Enter');
  for (const name of arrivals) await expect(report).toContainText(name);
  await expect(report).toContainText('moved to Documents');
  await expect(report.getByRole('button', { name: 'Documents', exact: true })).toBeVisible();
  await report.screenshot({ path: join(evidence, 'new-files.png') });
  await report.getByRole('button', { name: 'Undo in Files' }).press('Enter');
  await expect(row).toContainText('3 new files');
  expect(names.filter(name => !existsSync(join(src, name))).length).toBe(moved);
  await files.getByRole('button', { name: 'Undo', exact: true }).press('Enter');
  await expect(row).toContainText('14 loose files');
  await tab('map').click();
  await expect(station).toContainText('14 loose files');
  expect(names.every(name => existsSync(join(src, name)))).toBe(true);
  expect(suggestions).toBe(1);
});
