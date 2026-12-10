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

test('the Downloads band opens the Files review without answering the report', async ({ page }) => {
  test.setTimeout(180000);
  let requests = 0;
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().endsWith('/suggest-folders')) requests++;
  });
  const { state, directory, documents, links, folder, post, src, names, blank } =
    await downloadsReportDesk(page, sandbox!, model!);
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
    if (mode !== 'map') {
      await tab(mode).click();
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await expect(band).toContainText('11 loose files in Downloads');
    await expect(band).toContainText('Acme contract.pdf · demo.wav · Demos notes.txt · and 8 more');
    await expect(band.getByRole('button', { name: 'Read the report' })).toBeVisible();
    await button.press('Enter');
    const docs = list.getByRole('menuitem', { name: /^Documents/ });
    await expect(docs).toBeVisible();
    expect(await list.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth)).toBe(
      true
    );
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
  const picker = page.getByRole('dialog', { name: 'Choose a folder', exact: true });
  await picker.getByLabel('or paste a folder path').fill(join(src, 'Archive'));
  await picker.getByRole('button', { name: 'Use this path' }).press('Enter');
  await expect(picker).toContainText('overlaps Downloads');
  await picker.getByRole('button', { name: 'Cancel' }).press('Enter');
  await page.setViewportSize({ width: 820, height: 850 });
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
  // The model's grouping varies. Explicitly move one and leave one so both
  // halves of the receipt are always exercised.
  for (const [name, label] of [
    [names[0], 'Documents › Contracts'],
    [names[1], 'Leave in Downloads']
  ]) {
    await panel.getByRole('button', { name, exact: true }).press('Enter');
    await panel
      .getByRole('combobox', { name: `Destination for ${name}`, exact: true })
      .selectOption({ label });
  }
  const apply = panel.locator('[data-apply]');
  await expect(apply).toBeEnabled();
  const moved = Number((await apply.innerText()).match(/\d+/)?.[0]);
  const left = names.length - moved;
  expect(left).toBeGreaterThan(0);
  await apply.press('Enter');
  await expect(files.locator('.wf-undo-line')).toContainText(`Moved ${moved} item`);
  await tab('map').click();
  const movedTitle = `${moved} file${moved === 1 ? '' : 's'} moved to Documents`;
  await expect(band).toContainText(movedTitle);
  await expect(band).toContainText(
    `${left} left in Downloads as you reviewed ${left === 1 ? 'it' : 'them'}.`
  );
  await expect(building).toContainText('Report ready');
  const undoDoor = band.getByRole('button', { name: 'Undo in Files' });
  await expect(undoDoor).not.toHaveClass(/is-primary/);
  await band.screenshot({ path: join(evidence, 'after-move.png') });
  await undoDoor.press('Enter');
  await expect(files.getByRole('button', { name: 'Undo', exact: true })).toBeFocused();
  expect(names.filter(name => !existsSync(join(src, name))).length).toBe(moved);
  await tab('map').click();
  const read = band.getByRole('button', { name: 'Read the report' });
  await read.press('Enter');
  const report = page.locator('dialog.linked-look-report');
  await expect(report).toContainText(movedTitle);
  await report.getByRole('button', { name: 'Close', exact: true }).press('Enter');
  await expect.poll(state).toBe('kept');
  // A real look leaves a completed ticket, the hire leaves a welcome, and
  // Documents still has its Look around offer. Verify the result wins, then
  // prepare an otherwise-idle sandbox via its normal APIs, not a mocked band.
  await expect(band).toContainText('Look around Downloads');
  await post(`${links}/${documents.id}/look`, {});
  const reports = async () => (await (await page.request.get(links)).json()).folder_agents;
  await expect
    .poll(
      async () => (await reports()).find((r: { link: string }) => r.link === documents.id)?.state,
      { timeout: 90000 }
    )
    .toBe('reported');
  await post(`${links}/${documents.id}/keep`, {});
  for (const r of await reports()) {
    expect([directory.id, documents.id]).toContain(r.link);
    expect(
      (await page.request.delete(`/api/workspaces/${folder.id}/tasks/${r.ticket_id}`)).ok()
    ).toBe(true);
  }
  const updates = `/api/workspaces/${folder.id}/updates`;
  const { welcome } = await (await page.request.get(updates)).json();
  for (const message of welcome.messages || [])
    if (!message.seen_at)
      await post(`${updates}/seen`, {
        session_id: welcome.session_id,
        message_id: message.message_id,
        revision: message.revision
      });
  for (const name of ['Arrival A.txt', 'Arrival B.txt', 'Arrival C.txt'])
    writeFileSync(join(src, name), 'new');
  await page.reload();
  await expect(building).toContainText('3 new files');
  await expect(band).toContainText('3 new files in Downloads');
  await expect(read).toHaveCount(0);
  await band.screenshot({ path: join(evidence, 'new-files.png') });
  await post(`/api/workspaces/${folder.id}/tickets`, {
    state: 'ready',
    title: 'Check the receipts'
  });
  await page.reload();
  await expect(band).toContainText('Check the receipts');
  await expect(building).toContainText('3 new files');
  await tab('files').click();
  await expect(row).toContainText('3 new files');
  const undo = files.getByRole('button', { name: 'Undo', exact: true });
  await undo.press('Enter');
  await expect(files.locator('.wf-trash-status')).toContainText(`Put back ${moved} item`);
  await expect(row).toContainText('14 loose files');
  await tab('map').click();
  await expect(building).toContainText('14 loose files');
  expect(names.every(name => existsSync(join(src, name)))).toBe(true);
  expect(requests).toBe(1);
  await page.goto(`/workspaces/${blank.folder_slug}?mode=map`);
  await expect(band.getByRole('button', { name: 'Open message' })).toBeVisible();
  await expect(button).toHaveCount(0);
});
