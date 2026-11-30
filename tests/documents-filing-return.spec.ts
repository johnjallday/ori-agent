import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { filingWorkspace } from './helpers/filing-workspace';

test('Documents compares with the last opened scan, including scans with no candidates', async ({
  page,
  request
}) => {
  const sandbox = process.env.ORI_RETURN_REVIEW_SANDBOX;
  test.skip(!sandbox, 'Requires a fresh split-profile demo server');
  expect(existsSync(join(sandbox!, '.ori-demo-owner'))).toBe(true);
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
  writeFileSync(join(root, 'Acme-proposal.pdf'), 'Synthetic revision');
  expect(await scan()).toBe(false);
  await visit();
  await expect(panel).toContainText('Acme-proposal.pdf · Changed');
  await expect(panel).toContainText('Still waiting for client signature?');
  await panel.getByRole('button', { name: 'Edit reason' }).click();
  await panel.getByRole('textbox').fill('legal review');
  await panel.getByRole('button', { name: 'Save reason' }).click();
  await expect(panel).toContainText('Waiting for legal review');
  await panel.getByRole('button', { name: 'Bring back to review' }).click();
  await expect(panel).toContainText('Back in review. Scan again');
  expect(readFileSync(join(root, 'Acme-proposal.pdf'), 'utf8')).toBe('Synthetic revision');
});
