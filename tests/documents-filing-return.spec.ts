import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { filingWorkspace } from './helpers/filing-workspace';

test('Documents compares with the last opened scan, including scans with no candidates', async ({
  page,
  request
}) => {
  const sandbox = process.env.ORI_RETURN_REVIEW_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh split-profile demo server');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${process.cwd()}`
  );
  const root = join(sandbox!, 'home', 'Documents');
  mkdirSync(root, { recursive: true });
  const seed = (name: string) => {
    const p = join(root, name);
    writeFileSync(p, 'Synthetic ' + name);
    const old = new Date(Date.now() - 3600000);
    utimesSync(p, old, old);
  };
  seed('Acme-proposal.pdf');
  const ws = await filingWorkspace(request, 'Documents', root);
  const scan = async () => {
    const r = await request.post(ws.base + '/scan');
    expect(r.ok(), await r.text()).toBe(true);
    return (await r.json()).created;
  };
  const url =
    '/workspaces/' + encodeURIComponent(ws.slug) + '?view=details&panel=file-janitor&tab=review';
  const panel = page.getByRole('region', { name: 'Since last review' });
  const visit = async () => {
    await page.goto(url);
    await expect(panel).toBeVisible();
    await expect
      .poll(
        async () => (await (await request.get(ws.base + '/return-review')).json()).review.reviewed
      )
      .toBe(true);
  };
  const evidence = 'tasks/evidence-documents-filing-return-review';
  mkdirSync(evidence, { recursive: true });
  await visit();
  await expect(panel).toContainText('First review.');
  await panel.getByRole('button', { name: 'Review files' }).click();
  await panel.getByRole('button', { name: 'Waiting for…', exact: true }).click();
  await panel.getByRole('textbox').fill('client signature');
  await panel.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for client signature');
  await visit();
  await expect(panel).toContainText('Waiting for client signature');
  expect(await scan()).toBe(false);
  await visit();
  await expect(panel).toContainText('Unchanged: 1');
  await panel.screenshot({ path: join(evidence, 'waiting-reopened.png') });
  seed('Travel-receipt.pdf');
  expect(await scan()).toBe(true);
  expect(await scan()).toBe(false);
  await visit();
  await expect(panel).toContainText('New: 1 · Changed: 0 · Unchanged: 1');
  await panel.getByRole('button', { name: 'Review just changes' }).click();
  await expect(panel).toContainText('Travel-receipt.pdf · New');
  await expect(panel).not.toContainText('Acme-proposal.pdf');
  await panel.screenshot({ path: join(evidence, 'changes-only.png') });
  await visit();
  await expect(panel).toContainText('New: 1');
  expect(readFileSync(join(root, 'Acme-proposal.pdf'), 'utf8')).toBe('Synthetic Acme-proposal.pdf');
  // Both changes arrive between reviewed visits. Metadata alone cannot say
  // whether the new proposal is signed.
  seed('Taxi-receipt.pdf');
  writeFileSync(join(root, 'Acme-proposal.pdf'), 'Synthetic revision');
  expect(await scan()).toBe(true);
  await visit();
  await expect(panel).toContainText('Acme-proposal.pdf · Changed');
  await expect(panel).toContainText('Still waiting for client signature?');
  await panel.getByRole('button', { name: 'Review just changes' }).click();
  await expect(panel).toContainText('Taxi-receipt.pdf · New');
  await expect(panel).not.toContainText('Travel-receipt.pdf');
  await panel.screenshot({ path: join(evidence, 'receipt-and-changed-proposal.png') });
  expect((await (await request.get(ws.base)).json()).status.settings.paused).toBe(true);
  expect(readFileSync(join(root, 'Taxi-receipt.pdf'), 'utf8')).toBe('Synthetic Taxi-receipt.pdf');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await visit();
  await expect(panel).toContainText('Still waiting for client signature?');
  await expect(page.locator('html')).toHaveAttribute('data-bs-theme', 'dark');
  expect(await panel.evaluate(n => n.scrollWidth <= n.clientWidth)).toBe(true);
  await panel.screenshot({ path: join(evidence, 'narrow-dark-waiting.png') });
  await panel.getByRole('button', { name: 'Edit reason' }).click();
  await panel.getByRole('textbox').fill('legal review');
  await panel.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for legal review');
  await panel.getByRole('button', { name: 'Bring back to review' }).click();
  await expect(panel).toContainText('Back in review. Scan again');
  expect(readFileSync(join(root, 'Acme-proposal.pdf'), 'utf8')).toBe('Synthetic revision');
  // Set a note again, then replace the file at that name without returning it.
  await panel.getByRole('button', { name: 'Review files' }).click();
  const proposal = panel.getByRole('listitem').filter({ hasText: 'Acme-proposal.pdf' });
  await proposal.getByRole('button', { name: 'Waiting for…', exact: true }).click();
  await proposal.getByRole('textbox').fill('approval');
  await proposal.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for approval');
  seed('replacement.pdf');
  renameSync(join(root, 'replacement.pdf'), join(root, 'Acme-proposal.pdf'));
  await scan();
  await visit();
  await panel.getByRole('button', { name: 'Review just changes' }).click();
  await expect(proposal).toContainText('New');
  await expect(panel).not.toContainText('Waiting for approval');
  expect(readFileSync(join(root, 'Acme-proposal.pdf'), 'utf8')).toBe('Synthetic replacement.pdf');
  await proposal.getByRole('button', { name: 'Waiting for…', exact: true }).click();
  await proposal.getByRole('textbox').fill('second opinion');
  await proposal.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for second opinion');
  const oldScan = (await (await request.get(ws.base + '/return-review')).json()).review.scan;
  const other = join(sandbox!, 'home', 'Other');
  mkdirSync(other);
  const relink = await request.post(ws.base + '/relink', { data: { path: other } });
  expect(relink.ok(), await relink.text()).toBe(true);
  await page.goto(url);
  await expect(page.locator('#fileJanitorTab-review')).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(
    (await request.post(ws.base + '/return-review', { data: { scan: oldScan } })).status()
  ).toBe(409);
  const relinkBack = await request.post(ws.base + '/relink', { data: { path: root } });
  expect(relinkBack.ok(), await relinkBack.text()).toBe(true);
  await scan();
  await visit();
  await expect(panel).toContainText('First review.');
  await expect(panel).not.toContainText('second opinion');

  // In the shelf layout setting one source aside must not discard a manual
  // placement the person made for a different source in the same picture.
  mkdirSync(join(root, 'Work'));
  seed('Draft.txt');
  seed('Agenda.txt');
  await scan();
  const method = (await (await request.get(ws.base + '/method')).json()).layout;
  expect(
    (
      await request.post(ws.base + '/method', {
        data: { revision: method.revision, method: 'own_folders' }
      })
    ).ok()
  ).toBe(true);
  await visit();
  const shelves = page.locator('.fj-shelves');
  await expect(shelves.getByRole('button', { name: 'Draft.txt', exact: true })).toBeVisible();
  await shelves
    .getByRole('combobox', { name: 'Choose an existing folder' })
    .selectOption({ label: 'Work' });
  await shelves.getByRole('button', { name: 'Add shelf', exact: true }).click();
  await shelves.getByRole('button', { name: 'Draft.txt', exact: true }).click();
  await shelves.getByRole('button', { name: 'Move here: Work' }).click();
  await panel.getByRole('button', { name: 'Review files' }).click();
  const agenda = panel.getByRole('listitem').filter({ hasText: 'Agenda.txt' });
  await agenda.getByRole('button', { name: 'Waiting for…', exact: true }).click();
  await agenda.getByRole('textbox').fill('meeting');
  await agenda.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for meeting');
  await expect(shelves.getByRole('button', { name: 'Agenda.txt', exact: true })).toHaveCount(0);
  await expect(
    shelves
      .getByRole('region', { name: 'Work', exact: true })
      .getByRole('button', { name: 'Draft.txt', exact: true })
  ).toBeVisible();
  expect(readFileSync(join(root, 'Draft.txt'), 'utf8')).toBe('Synthetic Draft.txt');
});
